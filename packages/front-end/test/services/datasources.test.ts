import {
  DataSourceInterfaceWithParams,
  DataSourceProperties,
  ExposureQuery,
} from "shared/types/datasource";
import { describe, expect, it } from "vitest";
import {
  getExposureQueriesForProject,
  getHashAttributeIdentifierTypeMap,
  getSelectableIdentifierTypes,
} from "shared/util";
import {
  followAssignmentAttribute,
  getDefaultIdentifierType,
  getIdentifierTypeForHashAttribute,
  isIdentifierUndeclared,
  getCopiedAssignmentQueryNotice,
  getExposureQueriesInScope,
  getCopySourceIdentifierType,
  getDefaultIdentifierTypeForQuery,
  getGroupedIdentifierTypeOptions,
  getImportIdentifierTypes,
  getInitialExposureQuery,
  getInitialSettings,
  getMetricJoinIdentifierType,
  getNewExperimentDatasourceDefaults,
  getHashAttributeLinks,
  getSavedExposureQueryId,
  getUnavailableDefaultQueryId,
  omitUnavailableDefaultQuery,
  isExposureQueryUnavailable,
  resolveAssignmentIdentifier,
  validateSQL,
} from "@/services/datasources";

function makeExposureQuery(
  partial: Partial<ExposureQuery> &
    Pick<ExposureQuery, "userIdType" | "userIdTypes">,
): ExposureQuery {
  return {
    id: "exq_1",
    name: "Assignments",
    query: "SELECT 1",
    dimensions: [],
    ...partial,
  };
}

describe("validateSQL", () => {
  describe("empty SQL", () => {
    it("throws when sql is empty string", () => {
      expect(() => validateSQL("", [])).toThrow("SQL cannot be empty");
    });
  });

  describe("SELECT ... FROM shape", () => {
    it("accepts a minimal valid SELECT ... FROM query", () => {
      expect(() => validateSQL("SELECT 1 FROM dual", [])).not.toThrow();
    });

    it("accepts lowercase select and from", () => {
      expect(() => validateSQL("select col from my_table", [])).not.toThrow();
    });

    it("accepts multiline SELECT ... FROM", () => {
      expect(() =>
        validateSQL(
          `SELECT
            user_id,
            ts
          FROM events`,
          [],
        ),
      ).not.toThrow();
    });

    it("accepts SELECT DISTINCT", () => {
      expect(() =>
        validateSQL("SELECT DISTINCT user_id FROM users", ["user_id"]),
      ).not.toThrow();
    });

    it("throws when there is no SELECT", () => {
      expect(() => validateSQL("FROM users", [])).toThrow(
        "Invalid SQL. Expecting `SELECT ... FROM ...`",
      );
    });

    it("throws when there is SELECT but no FROM", () => {
      expect(() => validateSQL("SELECT user_id", [])).toThrow(
        "Invalid SQL. Expecting `SELECT ... FROM ...`",
      );
    });

    it("throws when the query does not match SELECT ... FROM", () => {
      expect(() => validateSQL("INSERT INTO t VALUES (1)", [])).toThrow(
        "Invalid SQL. Expecting `SELECT ... FROM ...`",
      );
    });
  });

  describe("trailing semicolons", () => {
    it("throws when the statement ends with a semicolon", () => {
      expect(() => validateSQL("SELECT x FROM y;", [])).toThrow(
        "Don't end your SQL statements with semicolons since it will break our generated queries",
      );
    });

    it("throws when the statement ends with semicolon and trailing spaces", () => {
      expect(() => validateSQL("SELECT x FROM y;   ", [])).toThrow(
        "Don't end your SQL statements with semicolons since it will break our generated queries",
      );
    });

    it("throws when the statement ends with semicolon and trailing newlines", () => {
      expect(() => validateSQL("SELECT x FROM y;\n\n", [])).toThrow(
        "Don't end your SQL statements with semicolons since it will break our generated queries",
      );
    });

    it("does not throw when a semicolon appears mid-query", () => {
      expect(() => validateSQL("SELECT ';' AS delim FROM t", [])).not.toThrow();
    });

    it("runs in linear time on a semicolon followed by many newlines", () => {
      // The old `/;(\s|\n)*$/` backtracked exponentially here
      const sql = "SELECT x FROM y;" + "\n".repeat(50000) + "z";
      const start = performance.now();
      expect(() => validateSQL(sql, [])).not.toThrow();
      expect(performance.now() - start).toBeLessThan(500);
    });
  });

  describe("required columns", () => {
    it("does not throw when requiredColumns is empty", () => {
      expect(() => validateSQL("SELECT a FROM b", [])).not.toThrow();
    });

    it("does not throw when all required columns appear in the query", () => {
      expect(() =>
        validateSQL("SELECT user_id, anonymous_id, timestamp FROM events", [
          "user_id",
          "anonymous_id",
          "timestamp",
        ]),
      ).not.toThrow();
    });

    it("matches column names case-insensitively", () => {
      expect(() =>
        validateSQL("SELECT USER_ID, Anonymous_Id FROM events", [
          "user_id",
          "anonymous_id",
        ]),
      ).not.toThrow();
    });

    it("throws listing missing columns when one column is absent", () => {
      expect(() =>
        validateSQL("SELECT user_id FROM events", ["user_id", "timestamp"]),
      ).toThrow('Missing the following required columns: "timestamp"');
    });

    it("throws listing multiple missing columns", () => {
      expect(() =>
        validateSQL("SELECT a FROM t", ["user_id", "timestamp"]),
      ).toThrow(
        'Missing the following required columns: "user_id", "timestamp"',
      );
    });

    it("allows SELECT * without naming required columns explicitly", () => {
      expect(() =>
        validateSQL("SELECT * FROM events", ["user_id", "timestamp"]),
      ).not.toThrow();
    });

    it("allows SELECT * with surrounding whitespace", () => {
      expect(() =>
        validateSQL("SELECT   *   FROM events", ["anything"]),
      ).not.toThrow();
    });

    it("still enforces required columns when listing explicit columns without star", () => {
      expect(() =>
        validateSQL("SELECT user_id, * FROM events", ["user_id", "timestamp"]),
      ).toThrow('Missing the following required columns: "timestamp"');
    });
  });

  describe("WITH (CTE) queries", () => {
    it("accepts a typical WITH ... SELECT ... FROM form", () => {
      expect(() =>
        validateSQL(
          `WITH prep AS (SELECT user_id FROM raw)
           SELECT user_id FROM prep`,
          ["user_id"],
        ),
      ).not.toThrow();
    });
  });
});

describe("getDefaultIdentifierTypeForQuery", () => {
  const query = makeExposureQuery({
    userIdType: "user_id",
    userIdTypes: ["user_id", "anonymous_id"],
  });

  it("returns the preferred identifier when the query declares it", () => {
    expect(getDefaultIdentifierTypeForQuery(query, "anonymous_id")).toBe(
      "anonymous_id",
    );
  });

  it("ignores a preferred identifier the query does not declare", () => {
    expect(getDefaultIdentifierTypeForQuery(query, "device_id")).toBe(
      "user_id",
    );
  });

  it("returns the first declared identifier when no preference is given", () => {
    expect(getDefaultIdentifierTypeForQuery(query)).toBe("user_id");
  });
});

describe("getMetricJoinIdentifierType", () => {
  // Set up with session_id, which stays the query's legacy identifier.
  const query = makeExposureQuery({
    userIdType: "session_id",
    userIdTypes: ["user_device_id"],
  });
  const settings = { queries: { exposure: [query] } };

  it("uses the identifier the experiment analyzes on over the legacy one", () => {
    expect(
      getMetricJoinIdentifierType({
        settings,
        exposureQueryId: query.id,
        exposureQueryIdentifierType: "user_device_id",
      }),
    ).toBe("user_device_id");
  });

  it("uses the query's identifier when it isn't a data source assignment query", () => {
    expect(
      getMetricJoinIdentifierType({
        settings,
        exposureQueryId: "cbeq_1",
        exposureQueryIdentifierType: undefined,
        unitIdentifierType: "user_device_id",
      }),
    ).toBe("user_device_id");
  });

  it("uses the saved identifier when the user can't see the query", () => {
    expect(
      getMetricJoinIdentifierType({
        settings,
        exposureQueryId: "exq_hidden",
        exposureQueryIdentifierType: "account_id",
      }),
    ).toBe("account_id");
  });

  it("has no identifier until a query is chosen", () => {
    expect(
      getMetricJoinIdentifierType({
        settings,
        exposureQueryId: "",
        exposureQueryIdentifierType: "account_id",
      }),
    ).toBeUndefined();
  });
});

describe("getExposureQueriesForProject", () => {
  const scoped = makeExposureQuery({
    id: "exq_a",
    userIdType: "user_id",
    userIdTypes: ["user_id"],
    projects: ["prj_a"],
  });
  const unscoped = makeExposureQuery({
    id: "exq_all",
    userIdType: "user_id",
    userIdTypes: ["user_id"],
    projects: [],
  });

  it("keeps unscoped queries and those scoped to the project", () => {
    const ids = (project: string) =>
      getExposureQueriesForProject([scoped, unscoped], project, []).map(
        (q) => q.id,
      );
    expect(ids("prj_a")).toEqual(["exq_a", "exq_all"]);
    expect(ids("prj_b")).toEqual(["exq_all"]);
  });

  it("scopes a query with no projects to its data source's", () => {
    expect(
      getExposureQueriesForProject([scoped, unscoped], "prj_b", ["prj_a"]),
    ).toEqual([]);
  });
});

describe("getExposureQueriesInScope", () => {
  const scoped = makeExposureQuery({
    id: "exq_a",
    userIdType: "user_id",
    userIdTypes: ["user_id"],
    projects: ["prj_a"],
  });
  const unscoped = makeExposureQuery({
    id: "exq_all",
    userIdType: "user_id",
    userIdTypes: ["user_id"],
    projects: [],
  });
  it("requires every holdout project to be covered", () => {
    const datasource = {
      projects: [],
      settings: { queries: { exposure: [scoped, unscoped] } },
    };
    expect(
      getExposureQueriesInScope(datasource, "", ["prj_a", "prj_b"]),
    ).toEqual([unscoped]);
  });
});

describe("isIdentifierUndeclared", () => {
  const query = makeExposureQuery({
    id: "exq_a",
    userIdType: "user_id",
    userIdTypes: ["user_id"],
  });

  it("is false for a query declaring the identifier", () => {
    expect(isIdentifierUndeclared(query, "user_id")).toBe(false);
  });

  it("flags an identifier the query no longer declares", () => {
    expect(isIdentifierUndeclared(query, "anon_id")).toBe(true);
  });

  it("is false without a query", () => {
    expect(isIdentifierUndeclared(undefined, "user_id")).toBe(false);
  });
});

describe("getCopiedAssignmentQueryNotice", () => {
  const dropped = makeExposureQuery({
    id: "exq_dropped",
    name: "Dropped",
    userIdType: "anonymous_id",
    userIdTypes: ["user_id"],
  });
  const other = makeExposureQuery({
    id: "exq_other",
    name: "Other",
    userIdType: "anonymous_id",
    userIdTypes: ["anonymous_id"],
  });
  const datasource = {
    id: "ds_1",
    settings: { queries: { exposure: [dropped, other] } },
  };
  const legacyCopy = {
    kind: "copy" as const,
    datasource: "ds_1",
    exposureQueryId: "exq_dropped",
  };

  it("explains a switch to another query declaring the source's identifier", () => {
    expect(
      getCopiedAssignmentQueryNotice(datasource, legacyCopy, {
        exposureQueryId: "exq_other",
        identifierType: "anonymous_id",
      }),
    ).toEqual({
      status: "info",
      message:
        '"Dropped" no longer declares the "anonymous_id" identifier type the source analyzed on, so this copy uses "Other", which does.',
    });
  });

  it("asks for an identifier when the copy's was left unset", () => {
    expect(
      getCopiedAssignmentQueryNotice(datasource, legacyCopy, {
        exposureQueryId: "exq_dropped",
      }),
    ).toEqual({
      status: "warning",
      message:
        'The source analyzed on "anonymous_id", which no assignment query here declares. Choose an identifier type for this copy.',
    });
  });

  it("warns when the copy measures different units than its source", () => {
    expect(
      getCopiedAssignmentQueryNotice(datasource, legacyCopy, {
        exposureQueryId: "exq_dropped",
        identifierType: "user_id",
      }),
    ).toEqual({
      status: "warning",
      message:
        'The source analyzed on "anonymous_id", which "Dropped" no longer declares. This copy analyzes on "user_id" instead, so it measures different units than the source.',
    });
  });

  it("words a template's notice for the new experiment", () => {
    expect(
      getCopiedAssignmentQueryNotice(
        datasource,
        { ...legacyCopy, kind: "template" },
        { exposureQueryId: "exq_dropped" },
      )?.message,
    ).toBe(
      'The template analyzed on "anonymous_id", which no assignment query here declares. Choose an identifier type for this experiment.',
    );
  });

  it("is null when the source's selection still works", () => {
    expect(
      getCopiedAssignmentQueryNotice(
        datasource,
        { kind: "copy", datasource: "ds_1", exposureQueryId: "exq_other" },
        { exposureQueryId: "exq_dropped", identifierType: "user_id" },
      ),
    ).toBeNull();
  });

  it("is null without a source, or for a source on another data source", () => {
    expect(
      getCopiedAssignmentQueryNotice(datasource, null, {
        exposureQueryId: "exq_other",
        identifierType: "anonymous_id",
      }),
    ).toBeNull();
    expect(
      getCopiedAssignmentQueryNotice(
        datasource,
        { ...legacyCopy, datasource: "ds_2" },
        { exposureQueryId: "exq_other", identifierType: "anonymous_id" },
      ),
    ).toBeNull();
  });
});

describe("getCopySourceIdentifierType", () => {
  const reordered = makeExposureQuery({
    id: "exq_1",
    userIdType: "anonymous_id",
    userIdTypes: ["user_id", "anonymous_id"],
  });
  const datasource = {
    id: "ds_1",
    settings: { queries: { exposure: [reordered] } },
  };

  it("is undefined without a source query", () => {
    expect(
      getCopySourceIdentifierType(datasource, {
        kind: "copy",
        datasource: "ds_1",
        exposureQueryId: "exq_gone",
      }),
    ).toBeUndefined();
  });
});

describe("getHashAttributeIdentifierTypeMap", () => {
  it("maps each attribute to every identifier type linked to it", () => {
    const map = getHashAttributeIdentifierTypeMap({
      type: "postgres",
      settings: {
        userIdTypes: [
          { userIdType: "user_id", attributes: ["id", "email"] },
          { userIdType: "device_id", attributes: ["id"] },
          { userIdType: "anonymous_id" },
        ],
      },
    } as unknown as DataSourceInterfaceWithParams);
    expect(map.get("id")).toEqual(["user_id", "device_id"]);
    expect(map.get("email")).toEqual(["user_id"]);
    expect(map.has("anonymous_id")).toBe(false);
  });

  it("links managed warehouse attributes by their identifier mapping", () => {
    const map = getHashAttributeIdentifierTypeMap({
      type: "growthbook_clickhouse",
      settings: {
        userIdTypes: [
          { userIdType: "user_id" },
          { userIdType: "device_id" },
          { userIdType: "session_id" },
        ],
      },
    } as unknown as DataSourceInterfaceWithParams);
    expect(map.get("session_id")).toEqual(["session_id"]);
    expect(map.get("anonymous_id")).toEqual(["device_id"]);
    expect(map.get("id")).toEqual(["device_id"]);
  });
});

describe("getSelectableIdentifierTypes", () => {
  it("de-duplicates across queries and keeps declaration order", () => {
    expect(
      getSelectableIdentifierTypes([
        makeExposureQuery({
          id: "exq_1",
          userIdType: "user_id",
          userIdTypes: ["user_id", "device_id"],
        }),
        makeExposureQuery({
          id: "exq_2",
          userIdType: "anonymous_id",
          userIdTypes: ["anonymous_id", "user_id"],
        }),
      ]),
    ).toEqual(["user_id", "device_id", "anonymous_id"]);
  });
});

describe("getGroupedIdentifierTypeOptions", () => {
  const identifierTypes = ["user_id", "anonymous_id"];

  it("returns a flat list when the data source has no linkages", () => {
    expect(
      getGroupedIdentifierTypeOptions({
        identifierTypes,
        hashAttributeIdentifierTypeMap: new Map(),
        hashAttribute: "id",
      }),
    ).toEqual([
      { label: "user_id", value: "user_id" },
      { label: "anonymous_id", value: "anonymous_id" },
    ]);
  });

  it("splits matching and non-matching identifiers once a linkage exists", () => {
    expect(
      getGroupedIdentifierTypeOptions({
        identifierTypes,
        hashAttributeIdentifierTypeMap: new Map([["id", ["user_id"]]]),
        hashAttribute: "id",
      }),
    ).toEqual([
      {
        label: "Matches hash attribute",
        options: [{ label: "user_id", value: "user_id" }],
      },
      {
        label: "Does not match hash attribute",
        options: [{ label: "anonymous_id", value: "anonymous_id" }],
      },
    ]);
  });

  it("omits the matching group when the hash attribute has no linkage", () => {
    expect(
      getGroupedIdentifierTypeOptions({
        identifierTypes,
        hashAttributeIdentifierTypeMap: new Map([["other", ["device_id"]]]),
        hashAttribute: "id",
      }),
    ).toEqual([
      {
        label: "Does not match hash attribute",
        options: [
          { label: "user_id", value: "user_id" },
          { label: "anonymous_id", value: "anonymous_id" },
        ],
      },
    ]);
  });
});

describe("getDefaultIdentifierType", () => {
  const identifierTypes = ["user_id", "anonymous_id"];

  it("keeps the stored identifier when it is still selectable", () => {
    expect(
      getDefaultIdentifierType({
        identifierTypes,
        hashAttributeIdentifierTypeMap: new Map([["id", ["anonymous_id"]]]),
        hashAttribute: "id",
        storedIdentifierType: "user_id",
      }),
    ).toBe("user_id");
  });

  it("pre-fills from the hash attribute when it resolves to exactly one identifier", () => {
    expect(
      getDefaultIdentifierType({
        identifierTypes,
        hashAttributeIdentifierTypeMap: new Map([["id", ["anonymous_id"]]]),
        hashAttribute: "id",
      }),
    ).toBe("anonymous_id");
  });

  it("prefers a linked identifier when the hash attribute links to several", () => {
    expect(
      getDefaultIdentifierType({
        identifierTypes: ["user_id", "anonymous_id", "device_id"],
        hashAttributeIdentifierTypeMap: new Map([
          ["id", ["anonymous_id", "device_id"]],
        ]),
        hashAttribute: "id",
      }),
    ).toBe("anonymous_id");
  });

  it("ignores a stored identifier that is no longer selectable", () => {
    expect(
      getDefaultIdentifierType({
        identifierTypes,
        hashAttributeIdentifierTypeMap: new Map(),
        hashAttribute: "id",
        storedIdentifierType: "device_id",
      }),
    ).toBe("user_id");
  });

  it("ignores a linkage to an identifier no query declares", () => {
    expect(
      getDefaultIdentifierType({
        identifierTypes,
        hashAttributeIdentifierTypeMap: new Map([["id", ["device_id"]]]),
        hashAttribute: "id",
      }),
    ).toBe("user_id");
  });

  it("returns undefined when there is nothing to select", () => {
    expect(
      getDefaultIdentifierType({
        identifierTypes: [],
        hashAttributeIdentifierTypeMap: new Map(),
        hashAttribute: "id",
      }),
    ).toBeUndefined();
  });
});

describe("getIdentifierTypeForHashAttribute", () => {
  const identifierTypes = ["anonymous_id", "user_id"];
  const hashAttributeIdentifierTypeMap = new Map([
    ["id", ["user_id"]],
    ["deviceId", ["anonymous_id"]],
    ["unlinkedToQuery", ["company_id"]],
  ]);

  it("switches to the identifier linked to the new hash attribute", () => {
    expect(
      getIdentifierTypeForHashAttribute({
        identifierTypes,
        hashAttributeIdentifierTypeMap,
        hashAttribute: "id",
        currentIdentifierType: "anonymous_id",
      }),
    ).toBe("user_id");
  });

  it("keeps an identifier already linked to the new hash attribute", () => {
    expect(
      getIdentifierTypeForHashAttribute({
        identifierTypes,
        hashAttributeIdentifierTypeMap,
        hashAttribute: "deviceId",
        currentIdentifierType: "anonymous_id",
      }),
    ).toBeNull();
  });

  it("keeps the current identifier when nothing selectable is linked", () => {
    for (const hashAttribute of ["unlinkedToQuery", "notLinked"]) {
      expect(
        getIdentifierTypeForHashAttribute({
          identifierTypes,
          hashAttributeIdentifierTypeMap,
          hashAttribute,
          currentIdentifierType: "anonymous_id",
        }),
      ).toBeNull();
    }
  });
});

describe("getImportIdentifierTypes", () => {
  it("starts on the identifier most queries list first", () => {
    expect(
      getImportIdentifierTypes([
        { userIdType: "user_id", userIdTypes: ["user_id"] },
        {
          userIdType: "anonymous_id",
          userIdTypes: ["anonymous_id", "user_id"],
        },
        { userIdType: "anonymous_id", userIdTypes: ["anonymous_id"] },
        { userIdType: "company_id", userIdTypes: ["company_id"] },
      ]),
    ).toEqual({
      identifierTypes: ["user_id", "anonymous_id", "company_id"],
      initialIdentifierType: "anonymous_id",
    });
  });

  it("breaks a tie with the earlier query", () => {
    expect(
      getImportIdentifierTypes([
        { userIdType: "user_id", userIdTypes: ["user_id"] },
        { userIdType: "anonymous_id", userIdTypes: ["anonymous_id"] },
      ]).initialIdentifierType,
    ).toBe("user_id");
  });
});

describe("getInitialSettings", () => {
  const clickhouseParams = {
    url: "http://localhost:8123",
    database: "default",
  };
  const postgresParams = {
    host: "localhost",
    database: "phoenix",
    defaultSchema: "public",
  };

  it("keeps the existing exposure query names for segment", () => {
    // @ts-expect-error minimal params for the test
    const settings = getInitialSettings("segment", postgresParams);
    expect(settings.queries.exposure.map((q) => q.name)).toEqual([
      "Anonymous Visitors",
      "Logged-in Users",
    ]);
  });

  it("builds langfuse exposure queries for user, session, and trace ids", () => {
    // @ts-expect-error minimal params for the test
    const settings = getInitialSettings("langfuse", clickhouseParams, {
      projectId: "proj_1",
    });
    expect(settings.queries.exposure.map((q) => q.id)).toEqual([
      "user_id",
      "session_id",
      "trace_id",
    ]);
    expect(settings.queries.exposure.map((q) => q.name)).toEqual([
      "Logged-in Users",
      "Sessions",
      "Traces",
    ]);
    for (const q of settings.queries.exposure) {
      expect(() =>
        validateSQL(q.query, [
          q.userIdType,
          "timestamp",
          "experiment_id",
          "variation_id",
          ...q.dimensions,
        ]),
      ).not.toThrow();
      expect(q.query).toContain("ARRAY JOIN");
      expect(q.query).toContain("startsWith(tag, 'gb.exp:')");
      expect(q.query).toContain("substring(splitByChar('=', tag)[1], 8)");
      expect(q.query).toContain("project_id = 'proj_1'");
    }
    expect(settings.queries.identityJoins).toHaveLength(1);
    expect(settings.queries.identityJoins[0].ids).toEqual([
      "user_id",
      "session_id",
    ]);
    for (const t of settings.userIdTypes) {
      expect(t.description).not.toEqual("");
    }
  });

  it("builds phoenix exposure queries against the root span", () => {
    // @ts-expect-error minimal params for the test
    const settings = getInitialSettings("phoenix", postgresParams, {
      projectName: "default",
    });
    expect(settings.queries.exposure.map((q) => q.id)).toEqual([
      "user_id",
      "session_id",
      "trace_id",
    ]);
    for (const q of settings.queries.exposure) {
      expect(() =>
        validateSQL(q.query, [
          q.userIdType,
          "timestamp",
          "experiment_id",
          "variation_id",
          ...q.dimensions,
        ]),
      ).not.toThrow();
      expect(q.query).toContain("jsonb_array_elements_text");
      expect(q.query).toContain("LIKE 'gb.exp:%'");
      expect(q.query).toContain("substr(split_part(gb_tags.tag, '=', 1), 8)");
      expect(q.query).toContain("public.traces");
      expect(q.query).toContain("root.parent_id IS NULL");
      expect(q.query).toContain("p.name = 'default'");
    }
    expect(settings.queries.identityJoins).toHaveLength(1);
  });

  it("omits the project filter when the option is blank", () => {
    for (const projectId of ["", "   "]) {
      // @ts-expect-error minimal params for the test
      const settings = getInitialSettings("langfuse", clickhouseParams, {
        projectId,
      });
      for (const q of settings.queries.exposure) {
        expect(q.query).not.toContain("project_id = '");
      }
    }
  });

  it("trims the project option before filtering", () => {
    // @ts-expect-error minimal params for the test
    const langfuse = getInitialSettings("langfuse", clickhouseParams, {
      projectId: " proj_1 ",
    });
    expect(langfuse.queries.exposure[0].query).toContain(
      "project_id = 'proj_1'",
    );
    // @ts-expect-error minimal params for the test
    const phoenix = getInitialSettings("phoenix", postgresParams, {
      projectName: "  ",
    });
    for (const q of phoenix.queries.exposure) {
      expect(q.query).not.toContain("p.name = '");
    }
  });
});

describe("getNewExperimentDatasourceDefaults", () => {
  function datasource(
    exposure: ExposureQuery[],
    projects: string[] = [],
  ): DataSourceInterfaceWithParams {
    return {
      id: "ds_1",
      projects,
      settings: { queries: { exposure } },
    } as unknown as DataSourceInterfaceWithParams;
  }
  const twoIdentifiers = makeExposureQuery({
    id: "exq_1",
    userIdType: "user_id",
    userIdTypes: ["user_id", "anon_id"],
  });
  const defaults = (
    ds: DataSourceInterfaceWithParams,
    initialValue: Parameters<
      typeof getNewExperimentDatasourceDefaults
    >[0]["initialValue"],
    extra: { isImport?: boolean; project?: string } = {},
  ) =>
    getNewExperimentDatasourceDefaults({
      datasources: [ds],
      settings: {},
      initialValue,
      ...extra,
    });

  it("keeps the identifier an imported row was counted on", () => {
    expect(
      defaults(
        datasource([twoIdentifiers]),
        {
          datasource: "ds_1",
          exposureQueryId: "exq_1",
          exposureQueryIdentifierType: "anon_id",
        },
        { isImport: true },
      ).exposureQueryIdentifierType,
    ).toBe("anon_id");
  });

  it("leaves the identifier for the user to choose when an import's is no longer declared", () => {
    const imported = {
      datasource: "ds_1",
      exposureQueryId: "exq_1",
      exposureQueryIdentifierType: "company_id",
    };
    expect(
      defaults(datasource([twoIdentifiers]), imported, { isImport: true })
        .exposureQueryIdentifierType,
    ).toBeUndefined();
    // With only one declared, there's nothing to choose
    expect(
      defaults(
        datasource([
          makeExposureQuery({
            id: "exq_1",
            userIdType: "user_id",
            userIdTypes: ["user_id"],
          }),
        ]),
        imported,
        { isImport: true },
      ).exposureQueryIdentifierType,
    ).toBe("user_id");
  });

  it("swaps an out-of-scope query for an in-scope one declaring the same identifier", () => {
    const ds = datasource([
      makeExposureQuery({
        id: "exq_other",
        userIdType: "anon_id",
        userIdTypes: ["anon_id"],
        projects: ["prj_other"],
      }),
      makeExposureQuery({
        id: "exq_first",
        userIdType: "user_id",
        userIdTypes: ["user_id"],
        projects: ["prj_a"],
      }),
      makeExposureQuery({
        id: "exq_same",
        userIdType: "anon_id",
        userIdTypes: ["anon_id"],
        projects: ["prj_a"],
      }),
    ]);
    expect(
      defaults(
        ds,
        {
          datasource: "ds_1",
          exposureQueryId: "exq_other",
          exposureQueryIdentifierType: "anon_id",
        },
        { project: "prj_a" },
      ),
    ).toEqual({
      datasource: "ds_1",
      exposureQueryId: "exq_same",
      exposureQueryIdentifierType: "anon_id",
    });
  });
});

describe("assignment identifier binding", () => {
  const users = makeExposureQuery({
    id: "users",
    userIdType: "user_id",
    userIdTypes: ["user_id"],
  });
  const visitors = makeExposureQuery({
    id: "visitors",
    userIdType: "anonymous_id",
    userIdTypes: ["anonymous_id"],
  });
  const both = makeExposureQuery({
    id: "both",
    userIdType: "user_id",
    userIdTypes: ["user_id", "anonymous_id"],
  });
  const links = new Map([
    ["id", ["user_id"]],
    ["deviceId", ["anonymous_id"]],
  ]);
  const resolve = (
    query: ExposureQuery,
    hashAttribute: string,
    identifierType?: string,
    map = links,
  ) =>
    resolveAssignmentIdentifier({
      query,
      identifierType,
      hashAttribute,
      hashAttributeIdentifierTypeMap: map,
    });

  it("settles on what the table declares, then on what the attribute links", () => {
    expect(resolve(visitors, "id")).toMatchObject({
      identifierType: "anonymous_id",
      choose: false,
      conflict: true,
      attribute: "deviceId",
    });
    expect(resolve(both, "deviceId", "anonymous_id")).toMatchObject({
      identifierType: "anonymous_id",
      choose: false,
      conflict: false,
    });
    // Left unset, the analysis takes the table's first, so it isn't settled.
    expect(resolve(both, "deviceId")).toMatchObject({
      identifierType: "user_id",
      choose: true,
      conflict: true,
    });
    expect(resolve(both, "id", undefined, new Map())).toMatchObject({
      identifierType: "user_id",
      choose: true,
      conflict: false,
      attribute: null,
    });
    // Leads back to an attribute only when exactly one is linked.
    expect(
      resolve(
        visitors,
        "id",
        undefined,
        new Map([...links, ["anonId", ["anonymous_id"]]]),
      ),
    ).toMatchObject({ conflict: true, attribute: null });
    expect(resolve(visitors, "unlinked")).toMatchObject({
      conflict: false,
      attribute: "deviceId",
    });
  });

  it("follows the attribute to its identifier, keeping a table that fits", () => {
    const follow = (
      exposureQueryId: string,
      hashAttribute: string,
      identifierType = "",
    ) =>
      followAssignmentAttribute({
        queries: [users, visitors, both],
        hashAttribute,
        hashAttributeIdentifierTypeMap: links,
        exposureQueryId,
        identifierType,
      });
    expect(follow("users", "deviceId")).toEqual({
      exposureQueryId: "visitors",
      identifierType: "anonymous_id",
    });
    expect(follow("both", "deviceId")).toEqual({
      exposureQueryId: "both",
      identifierType: "anonymous_id",
    });
    // Already explicit, or the table declares only that one.
    expect(follow("both", "deviceId", "anonymous_id")).toBeNull();
    expect(follow("users", "id")).toBeNull();
    expect(follow("users", "unlinked")).toBeNull();
  });

  it("leaves an unavailable selection for the user to change", () => {
    const follow = (unavailable: boolean) =>
      followAssignmentAttribute({
        queries: [users, visitors, both],
        hashAttribute: "deviceId",
        hashAttributeIdentifierTypeMap: links,
        exposureQueryId: "hidden",
        identifierType: "anonymous_id",
        unavailable,
      });
    expect(follow(true)).toBeNull();
    // Out of scope rather than unavailable, it still follows.
    expect(follow(false)).toEqual({
      exposureQueryId: "visitors",
      identifierType: "anonymous_id",
    });
  });
});

describe("getInitialExposureQuery", () => {
  const datasource = {
    type: "postgres",
    params: { defaultSchema: "analytics" },
    settings: {
      userIdTypes: [{ userIdType: "anonymous_id" }, { userIdType: "user_id" }],
    },
  } as unknown as DataSourceInterfaceWithParams;

  it("covers the requested identifiers, else every declared one", () => {
    const requested = getInitialExposureQuery(datasource, ["user_id"]);
    expect(requested).toMatch(/^ {2}user_id,$/m);
    expect(requested).not.toContain("anonymous_id");

    const all = getInitialExposureQuery(datasource);
    expect(all).toMatch(/^ {2}anonymous_id,$/m);
    expect(all).toMatch(/^ {2}user_id,$/m);
  });

  it("falls back to user_id when the Data Source declares no identifiers", () => {
    const sql = getInitialExposureQuery({
      ...datasource,
      settings: { userIdTypes: [], schemaFormat: "segment" },
    } as unknown as DataSourceInterfaceWithParams);
    expect(sql).toMatch(/^SELECT\n {2}user_id,/);
    expect(sql).toContain("user_id is not null");
  });

  it("keeps rows with any of a tracker's identifiers", () => {
    const sql = getInitialExposureQuery({
      ...datasource,
      settings: { ...datasource.settings, schemaFormat: "snowplow" },
    });
    expect(sql).toContain("domain_userid as anonymous_id");
    expect(sql).toContain("(domain_userid is not null OR user_id is not null)");
  });

  it("reads GA4 experiment and variation ids from either value column", () => {
    const sql = getInitialExposureQuery({
      ...datasource,
      settings: { ...datasource.settings, schemaFormat: "ga4" },
    });
    expect(sql).toContain(
      "COALESCE(variation_id_param.value.string_value, CAST(variation_id_param.value.int_value AS STRING)) AS variation_id",
    );
    expect(sql).toContain(
      "COALESCE(experiment_id_param.value.string_value, CAST(experiment_id_param.value.int_value AS STRING)) AS experiment_id",
    );
  });
});

// GA4-specific helpers are covered in googleAnalytics4.test.ts.

describe("saved assignment queries the user can't see", () => {
  const settings = {
    queries: {
      exposure: [
        makeExposureQuery({
          id: "anon",
          userIdType: "anonymous_id",
          userIdTypes: ["anonymous_id"],
        }),
        makeExposureQuery({
          id: "user",
          userIdType: "user_id",
          userIdTypes: ["user_id"],
        }),
      ],
    },
  };
  const datasource = { id: "ds_a", settings };
  const saved = (exposureQueryId: string) => ({
    datasource: "ds_a",
    exposureQueryId,
  });

  it("keeps a saved id that isn't in the visible list", () => {
    expect(getSavedExposureQueryId(settings, "hidden", "user_id")).toBe(
      "hidden",
    );
    expect(
      isExposureQueryUnavailable(datasource, "hidden", saved("hidden")),
    ).toBe(true);
  });

  it("keeps a visible saved id", () => {
    expect(getSavedExposureQueryId(settings, "anon", "user_id")).toBe("anon");
    expect(isExposureQueryUnavailable(datasource, "anon", saved("anon"))).toBe(
      false,
    );
  });

  it("matches a legacy record without an id on its identifier", () => {
    expect(getSavedExposureQueryId(settings, undefined, "user_id")).toBe(
      "user",
    );
    expect(getSavedExposureQueryId(settings, "", "page_id")).toBe("");
  });

  it("isn't unavailable without an id or before the Data Source loads", () => {
    expect(isExposureQueryUnavailable(datasource, "", saved(""))).toBe(false);
    expect(
      isExposureQueryUnavailable(undefined, "hidden", saved("hidden")),
    ).toBe(false);
  });

  it("isn't unavailable for an id left from another Data Source", () => {
    // Switched from ds_b, whose saved query stayed selected
    expect(
      isExposureQueryUnavailable(datasource, "hidden", {
        datasource: "ds_b",
        exposureQueryId: "hidden",
      }),
    ).toBe(false);
    // Back on the saved Data Source with another one's query
    expect(
      isExposureQueryUnavailable(datasource, "ds_b_query", saved("hidden")),
    ).toBe(false);
    // Nothing saved: a new record
    expect(isExposureQueryUnavailable(datasource, "hidden", null)).toBe(false);
  });
});

describe("a legacy record whose default assignment query isn't visible", () => {
  const makeDatasource = (ids: string[], exposureQueries = true) => ({
    settings: {
      queries: {
        exposure: ids.map((id) =>
          makeExposureQuery({
            id,
            userIdType: "anonymous_id",
            userIdTypes: ["anonymous_id"],
          }),
        ),
      },
    },
    properties: { exposureQueries } as DataSourceProperties,
  });
  const record = { datasource: "ds_a", exposureQueryId: "" };

  it("names the default query instead of another one with its identifier", () => {
    const datasource = makeDatasource(["other"]);
    expect(getUnavailableDefaultQueryId(datasource, record)).toBe(
      "anonymous_id",
    );
    expect(
      getUnavailableDefaultQueryId(datasource, {
        ...record,
        userIdType: "user",
      }),
    ).toBe("user_id");
  });

  it("is null when the default is visible, an id is saved, or the Data Source has no assignment queries", () => {
    expect(
      getUnavailableDefaultQueryId(makeDatasource(["anonymous_id"]), record),
    ).toBeNull();
    expect(
      getUnavailableDefaultQueryId(makeDatasource(["other"]), {
        ...record,
        exposureQueryId: "hidden",
      }),
    ).toBeNull();
    expect(
      getUnavailableDefaultQueryId(makeDatasource([], false), record),
    ).toBeNull();
  });

  it("leaves the selection out of a save until the user chooses another", () => {
    const values = {
      datasource: "ds_a",
      exposureQueryId: "anonymous_id",
      exposureQueryIdentifierType: undefined,
      segment: "seg_1",
    };
    expect(omitUnavailableDefaultQuery(values, record, "anonymous_id")).toEqual(
      { datasource: "ds_a", segment: "seg_1" },
    );
    const chosen = {
      ...values,
      exposureQueryId: "other",
      exposureQueryIdentifierType: "anonymous_id",
    };
    expect(omitUnavailableDefaultQuery(chosen, record, "anonymous_id")).toEqual(
      chosen,
    );
    const otherDatasource = { ...values, datasource: "ds_b" };
    expect(
      omitUnavailableDefaultQuery(otherDatasource, record, "anonymous_id"),
    ).toHaveProperty("exposureQueryId", "anonymous_id");
  });
});

describe("getHashAttributeLinks", () => {
  it("lists each attribute's selectable links and drops the rest", () => {
    expect(
      getHashAttributeLinks({
        identifierTypes: ["user_id", "anonymous_id"],
        hashAttributeIdentifierTypeMap: new Map([
          ["id", ["anonymous_id"]],
          ["company", ["org_id", "user_id"]],
          ["device", ["device_id"]],
        ]),
      }),
    ).toEqual([
      { attribute: "id", identifierTypes: ["anonymous_id"] },
      { attribute: "company", identifierTypes: ["user_id"] },
    ]);
  });
});
