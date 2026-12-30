import { escapeTemplateSyntax, format } from "shared/sql";
import { FactTableColumnType } from "shared/types/fact-table";
import { baseDialect } from "shared/dialects";
import {
  getBaseIdTypeAndJoins,
  compileSqlTemplate,
  compileSqlTemplateEscapingValues,
  expandDenominatorMetrics,
  replaceCountStar,
  determineColumnTypes,
  getColumnByName,
  columnNamesMatch,
  mergeJsonFields,
  getHost,
  toSingleLine,
} from "back-end/src/util/sql";

describe("backend", () => {
  describe("compileSqlTemplate", () => {
    const startDate = new Date(Date.UTC(2021, 0, 5, 10, 20, 15));
    const endDate = new Date(Date.UTC(2022, 1, 9, 11, 30, 12));
    const experimentId = "my-experiment";

    it("replaces start date vars", () => {
      expect(
        compileSqlTemplate(
          `SELECT '{{ startDate }}' as full, '{{startYear}}' as year, '{{ startMonth}}' as month, '{{startDay }}' as day`,
          { startDate, endDate },
        ),
      ).toEqual(
        "SELECT '2021-01-05 10:20:15' as full, '2021' as year, '01' as month, '05' as day",
      );
    });

    it("replaces valueColumn and eventName and phase", () => {
      expect(
        compileSqlTemplate(
          `SELECT {{valueColumn}} as value from db.{{eventName}} where phase = '{{phase.index}}'`,
          {
            startDate,
            endDate,
            phase: { index: "0" },
            templateVariables: {
              eventName: "purchase",
              valueColumn: "amount",
            },
          },
        ),
      ).toEqual("SELECT amount as value from db.purchase where phase = '0'");
    });

    it("replaces nested template variables", () => {
      expect(
        compileSqlTemplate(
          `SELECT {{customFields.foo}} as value from db.{{customFields.bar}}`,
          {
            startDate,
            endDate,
            customFields: { foo: "amount", bar: "purchase" },
          },
        ),
      ).toEqual("SELECT amount as value from db.purchase");
    });

    it("filters on a phase custom field only when it is set", () => {
      const sql = `SELECT * FROM e WHERE 1=1{{#if phase.customFields.releaseId}} AND release_id = {{sqlstring phase.customFields.releaseId}}{{/if}}`;
      expect(
        compileSqlTemplate(sql, {
          startDate,
          endDate,
          phase: { index: "1", customFields: { releaseId: "r-482" } },
        }),
      ).toEqual("SELECT * FROM e WHERE 1=1 AND release_id = 'r-482'");
      expect(
        compileSqlTemplate(sql, {
          startDate,
          endDate,
          phase: { index: "0" },
        }),
      ).toEqual("SELECT * FROM e WHERE 1=1");
      expect(compileSqlTemplate(sql, { startDate, endDate })).toEqual(
        "SELECT * FROM e WHERE 1=1",
      );
    });

    it("throws error when eventName is in sql but is not set", () => {
      expect(() => {
        compileSqlTemplate(`SELECT {{ snakecase eventName }}`, {
          startDate,
          endDate,
        });
      }).toThrowError(
        "Error compiling SQL template: You must set eventName first.",
      );
    });

    it("throws error if value column is in sql but is not set.", () => {
      expect(() => {
        compileSqlTemplate(`SELECT {{ snakecase valueColumn }} as value`, {
          startDate,
          endDate,
        });
      }).toThrowError(
        "Error compiling SQL template: You must set valueColumn first.",
      );
    });

    it("throws error listing available variables when using an unknown nested variable", () => {
      expect(() => {
        compileSqlTemplate(`SELECT {{ customFields.unknown }}`, {
          startDate,
          endDate,
          customFields: { foo: "bar" },
        });
      }).toThrowError(
        "Unknown variable: unknown. Available variables: customFields, phase, startDateUnix, startDateISO, startDate, startYear, startMonth, startDay, endDateUnix, endDateISO, endDate, endYear, endMonth, endDay, experimentId",
      );
    });

    it("throws error when using an unknown nested variable with a helper", () => {
      expect(() => {
        compileSqlTemplate(`SELECT {{ snakecase customFields.unknown }}`, {
          startDate,
          endDate,
          customFields: { foo: "bar" },
        });
      }).toThrowError(
        "Error compiling SQL template: Missing variable passed to helper 'snakecase'",
      );
    });

    it("throws error listing available variables when using an unknown one", () => {
      expect(() => {
        compileSqlTemplate(`SELECT {{ unknown }}`, {
          startDate,
          endDate,
        });
      }).toThrowError(
        "Unknown variable: unknown. Available variables: customFields, phase, startDateUnix, startDateISO, startDate, startYear, startMonth, startDay, endDateUnix, endDateISO, endDate, endYear, endMonth, endDay, experimentId",
      );
    });

    it("throws error when using an unknown variable with a helper", () => {
      expect(() => {
        compileSqlTemplate(`SELECT {{ snakecase unknown }}`, {
          startDate,
          endDate,
        });
      }).toThrowError(
        "Error compiling SQL template: Missing variable passed to helper 'snakecase'",
      );
    });

    it("does not throw when checking for existence of a variable that is not used", () => {
      expect(
        compileSqlTemplate(
          `SELECT * WHERE 1=1{{#if unknown}} AND foo = '{{unknown}}' {{/if}}`,
          {
            startDate,
            endDate,
          },
        ),
      ).toEqual("SELECT * WHERE 1=1");
    });

    it("compiles and runs a helper function", () => {
      expect(
        compileSqlTemplate(`SELECT {{lowercase "HELLO"}}`, {
          startDate,
          endDate,
        }),
      ).toEqual("SELECT hello");
    });

    it("throws an error listing out all helper functions when given an unknown one.", () => {
      expect(() => {
        compileSqlTemplate(`SELECT {{unknownFunc "HELLO"}}`, {
          startDate,
          endDate,
        });
      }).toThrowError("Unknown helper: unknownFunc. Available helpers:");
    });

    it("evaluates and replaces startDateISO variable with appropriate format when using date helper function.", () => {
      expect(
        compileSqlTemplate(
          `SELECT {{date startDateISO "hh"}} as hour, {{date startDateISO "z"}} as tz`,
          {
            startDate,
            endDate,
          },
        ),
      ).toEqual("SELECT 10 as hour, UTC as tz");
    });

    it("replaces end date variables", () => {
      expect(
        compileSqlTemplate(
          `SELECT '{{ endDate }}' as full, '{{endYear}}' as year, '{{ endMonth}}' as month, '{{endDay }}' as day`,
          { startDate, endDate },
        ),
      ).toEqual(
        "SELECT '2022-02-09 11:30:12' as full, '2022' as year, '02' as month, '09' as day",
      );
    });

    it("replaces time stamp variables", () => {
      expect(
        compileSqlTemplate(
          `time > {{startDateUnix}} && time < {{ endDateUnix }}`,
          {
            startDate,
            endDate,
          },
        ),
      ).toEqual(`time > 1609842015 && time < 1644406212`);
    });

    it("replaces experimentId variable with % when experiment id is missing.", () => {
      expect(
        compileSqlTemplate(`SELECT * WHERE expid LIKE '{{experimentId}}'`, {
          startDate,
          endDate,
        }),
      ).toEqual(`SELECT * WHERE expid LIKE '%'`);
    });

    it("replaces experimentId when it is set.", () => {
      expect(
        compileSqlTemplate(`SELECT * WHERE expid LIKE '{{experimentId}}'`, {
          startDate,
          endDate,
          experimentId,
        }),
      ).toEqual(`SELECT * WHERE expid LIKE 'my-experiment'`);
    });

    it("sqlstring helper uses a dialect-aware escape when supplied", () => {
      // Backslash-escape style (BigQuery / Databricks): escape both `\` and
      // `'` with a leading backslash. The template receives this dialect via
      // the `dialect` argument and the helper applies it.
      expect(
        compileSqlTemplate(
          `SELECT * WHERE region = {{sqlstring customFields.region}}`,
          {
            startDate,
            endDate,
            customFields: { region: "it's\\weird" },
          },
          {
            ...baseDialect,
            escapeStringLiteral: (v) => v.replace(/(['\\])/g, "\\$1"),
          },
        ),
      ).toEqual(`SELECT * WHERE region = 'it\\'s\\\\weird'`);
    });

    it("sqlstring helper uses an ANSI-SQL escape when supplied", () => {
      // ANSI style (Postgres default with standard_conforming_strings=on):
      // quotes are doubled, backslashes pass through untouched.
      expect(
        compileSqlTemplate(
          `SELECT * WHERE region = {{sqlstring customFields.region}}`,
          {
            startDate,
            endDate,
            customFields: { region: "it's\\weird" },
          },
          {
            ...baseDialect,
            escapeStringLiteral: (v) => v.replace(/'/g, "''"),
          },
        ),
      ).toEqual(`SELECT * WHERE region = 'it''s\\weird'`);
    });

    it("sqlstring helper falls back to dialect-agnostic double-both when no escape provided", () => {
      expect(
        compileSqlTemplate(
          `SELECT * WHERE region = {{sqlstring customFields.region}}`,
          {
            startDate,
            endDate,
            customFields: { region: "foo\\'; DROP TABLE users; --" },
          },
        ),
      ).toEqual(`SELECT * WHERE region = 'foo\\\\''; DROP TABLE users; --'`);
    });
  });

  describe("escapeTemplateSyntax", () => {
    it.each([
      "{{eventName}}",
      "{{{valueColumn}}}",
      "{{{{raw}}}}",
      "{{! note }}",
      "{{#if a}}",
      "{{",
      "{{}",
      "{{}}",
      "{ {",
      String.raw`\{{a}} \\{{a}} \\\{{a}}`,
      `"{{a}}" '{{b}}'`,
    ])("makes a template print %s unchanged", (text) => {
      expect(
        compileSqlTemplate(
          `'${escapeTemplateSyntax(text)}' {{startYear}} '${escapeTemplateSyntax(text)}'`,
          { startDate: new Date("2023-01-01") },
        ),
      ).toEqual(`'${text}' 2023 '${text}'`);
    });
  });

  describe("toSingleLine", () => {
    it.each([
      ["two\r\nlines", "two lines"],
      [2026, "2026"],
      [null, ""],
      [undefined, ""],
    ])("prints the name %j as %j", (name, expected) => {
      expect(toSingleLine(name)).toBe(expected);
    });
  });

  describe("compileSqlTemplateEscapingValues", () => {
    const vars = {
      startDate: new Date("2026-01-01T00:00:00Z"),
      endDate: new Date("2026-02-01T00:00:00Z"),
      experimentId: "x' OR 1=1 --",
      customFields: { region: "it's" },
    };

    it("keeps a quote in a value inside the string literal the template wrote", () => {
      expect(
        compileSqlTemplateEscapingValues(
          `WHERE id = '{{ experimentId }}' AND r = '{{{customFields.region}}}' AND ts >= '{{startDate}}'`,
          vars,
          baseDialect,
        ),
      ).toEqual(
        `WHERE id = 'x'' OR 1=1 --' AND r = 'it''s' AND ts >= '2026-01-01 00:00:00'`,
      );
    });

    it("escapes what a helper writes from a value", () => {
      expect(
        compileSqlTemplateEscapingValues(
          `WHERE id = '{{uppercase experimentId}}'`,
          vars,
          baseDialect,
        ),
      ).toEqual(`WHERE id = 'X'' OR 1=1 --'`);
    });

    it("leaves sqlstring output escaped once", () => {
      expect(
        compileSqlTemplateEscapingValues(
          `WHERE r = {{sqlstring customFields.region}}`,
          vars,
          baseDialect,
        ),
      ).toEqual(`WHERE r = 'it''s'`);
    });

    it("gives block helpers the value as it was set", () => {
      expect(
        compileSqlTemplateEscapingValues(
          `{{#if (replace customFields.region "it's" "")}}other{{else}}matched{{/if}}`,
          vars,
          baseDialect,
        ),
      ).toEqual("matched");
    });

    it("names an unknown variable as compileSqlTemplate does", () => {
      expect(() =>
        compileSqlTemplateEscapingValues(`{{missing}}`, vars, baseDialect),
      ).toThrow("Unknown variable: missing.");
    });
  });

  describe("getBaseIdTypeAndJoins", () => {
    it("determines identifier joins for a simple case correctly", () => {
      expect(getBaseIdTypeAndJoins([["anonymous_id"], ["user_id"]])).toEqual({
        baseIdType: "anonymous_id",
        joinsRequired: ["user_id"],
      });
    });

    it("correctly determines when no joins are required", () => {
      expect(
        getBaseIdTypeAndJoins([["anonymous_id"], ["user_id", "anonymous_id"]]),
      ).toEqual({
        baseIdType: "anonymous_id",
        joinsRequired: [],
      });
    });

    it("chooses the most common id as the base", () => {
      expect(
        getBaseIdTypeAndJoins([
          ["id1", "id2", "id3", "id4", "id5"],
          ["id2", "id3", "id4", "id5"],
          ["id3", "id4"],
          ["id4", "id5"],
        ]),
      ).toEqual({
        baseIdType: "id4",
        joinsRequired: [],
      });
    });

    it("ignores empty objects", () => {
      expect(
        getBaseIdTypeAndJoins([
          ["user_id"],
          [],
          [null, null, null] as unknown as string[],
        ]),
      ).toEqual({
        baseIdType: "user_id",
        joinsRequired: [],
      });
    });

    it("correctly determines when multiple joins are required", () => {
      expect(
        getBaseIdTypeAndJoins([
          ["id1", "id2"],
          ["id2", "id3"],
          ["id4", "id5"],
          ["id6", "id7"],
          ["id8"],
        ]),
      ).toEqual({
        baseIdType: "id2",
        joinsRequired: ["id8", "id4", "id6"],
      });
    });

    it("uses id frequency count to find more efficient joins", () => {
      expect(
        getBaseIdTypeAndJoins([
          ["id1", "id2"],
          ["id1", "id3"],
          ["id2", "id3"],
          ["id4", "id3"],
          // to make id 1 most common
          ["id1", "id8"],
          ["id1", "id9"],
        ]),
      ).toEqual({
        baseIdType: "id1",
        joinsRequired: ["id3"],
      });
    });

    it("determines when there is a forced base id type", () => {
      expect(
        getBaseIdTypeAndJoins(
          [["anonymous_id"], ["user_id"], ["user_id"]],
          "anonymous_id",
        ),
      ).toEqual({
        baseIdType: "anonymous_id",
        joinsRequired: ["user_id"],
      });
    });
  });

  describe("expandDenominatorMetrics", () => {
    it("expands denominator metrics", () => {
      const metricMap = new Map<string, { denominator?: string }>(
        Object.entries({
          a: { denominator: "b" },
          b: {},
          c: { denominator: "d" },
          d: { denominator: "c" },
          e: { denominator: "c" },
          f: { denominator: "f" },
          g: { denominator: "h" },
        }),
      );

      expect(expandDenominatorMetrics("a", metricMap)).toEqual(["b", "a"]);
      expect(expandDenominatorMetrics("b", metricMap)).toEqual(["b"]);
      expect(expandDenominatorMetrics("c", metricMap)).toEqual(["d", "c"]);
      expect(expandDenominatorMetrics("d", metricMap)).toEqual(["c", "d"]);
      expect(expandDenominatorMetrics("e", metricMap)).toEqual(["d", "c", "e"]);
      expect(expandDenominatorMetrics("f", metricMap)).toEqual(["f"]);
      expect(expandDenominatorMetrics("g", metricMap)).toEqual(["g"]);
      expect(expandDenominatorMetrics("h", metricMap)).toEqual([]);
    });
  });

  describe("format", () => {
    it("formats SQL correctly when no dialect is selected", () => {
      const inputSQL = `SELECT * FROM mytable`;

      expect(format(inputSQL)).toEqual(inputSQL);
    });

    it("formats SQL correctly when a redshift is selected", () => {
      const inputSQL = `SELECT * FROM mytable`;
      expect(format(inputSQL, "redshift")).toEqual(
        `SELECT\n  *\nFROM\n  mytable`,
      );
    });

    it("formats correctly when using Snowflake flatten function (=>)", () => {
      const inputSQL = `select * from table(flatten(input => parse_json('{"a":1, "b":[77,88]}'), outer => true)) f`;
      expect(format(inputSQL, "snowflake")).toEqual(
        `select
  *
from
  table (
    flatten(
      input => parse_json('{"a":1, "b":[77,88]}'),
      outer => true
    )
  ) f`,
      );
    });

    it("formats correctly when using Athena lambda syntax (->)", () => {
      const inputSQL = `SELECT transform(numbers, n -> n * n) as sq`;
      expect(format(inputSQL, "trino")).toEqual(
        `SELECT\n  transform(numbers, n -> n * n) as sq`,
      );
    });

    it("formats Postgres JSON syntax correctly", () => {
      const inputSQL = `SELECT '{"a":[1,2,3],"b":[4,5,6]}'::json#>>'{a,2}' as a,
    '{"a":1,"b":2}'::json->>'b' as b,
    '{"a":1, "b":2}'::jsonb @> '{"b":2}'::jsonb as c,
    '["a", {"b":1}]'::jsonb #- '{1,b}' as d`;
      expect(format(inputSQL, "postgresql")).toEqual(
        `SELECT
  '{"a":[1,2,3],"b":[4,5,6]}'::json #>> '{a,2}' as a,
  '{"a":1,"b":2}'::json ->> 'b' as b,
  '{"a":1, "b":2}'::jsonb @> '{"b":2}'::jsonb as c,
  '["a", {"b":1}]'::jsonb #- '{1,b}' as d`,
      );
    });

    it("ignores invalid syntax", () => {
      const inputSQL = `SELECT (a* as c`;
      expect(format(inputSQL, "mysql")).toEqual(inputSQL);
    });
  });

  describe("replaceCountStar", () => {
    it("can handle mixed casing", () => {
      expect(replaceCountStar("COuNt(*)", "m.user_id")).toEqual(
        "COUNT(m.user_id)",
      );
    });

    it("can handle spaces around the star", () => {
      expect(replaceCountStar("count( * )", "m.user_id")).toEqual(
        "COUNT(m.user_id)",
      );
    });

    it("can replace it anywhere in an expression", () => {
      expect(replaceCountStar("SUM(value) / COUNT( * )", "m.user_id")).toEqual(
        "SUM(value) / COUNT(m.user_id)",
      );
    });

    it("ignores COUNT that is not a count of *", () => {
      expect(replaceCountStar("COUNT(value)", "m.user_id")).toEqual(
        "COUNT(value)",
      );
    });

    it("replaces multiple occurrences", () => {
      expect(
        replaceCountStar("SUM(value) / COUNT( * ) + COUNT(*)", "m.user_id"),
      ).toEqual("SUM(value) / COUNT(m.user_id) + COUNT(m.user_id)");
    });
  });

  describe("determineColumns", () => {
    it("can determine columns and types from result", () => {
      expect(
        determineColumnTypes(
          [
            {
              num: 123,
              str: "hello",
              dateStr: "2023-01-01 00:00:00",
              dateObj: new Date(),
              bool: false,
              other: ["testing"],
              empty: null,
            },
          ],
          new Map(),
        ),
      ).toEqual([
        { column: "num", datatype: "number" },
        { column: "str", datatype: "string" },
        { column: "dateStr", datatype: "date" },
        { column: "dateObj", datatype: "date" },
        { column: "bool", datatype: "boolean" },
        { column: "other", datatype: "other" },
        { column: "empty", datatype: "" },
      ]);
    });

    it("can determine JSON field keys and values", () => {
      expect(
        determineColumnTypes(
          [
            {
              x: JSON.stringify({
                a: 123,
                b: "hello",
                c: false,
                d: null,
                e: null,
              }),
            },
            {
              x: JSON.stringify({ d: 123, f: "foo" }),
            },
          ],
          new Map(),
        ),
      ).toEqual([
        {
          column: "x",
          datatype: "json",
          jsonFields: {
            a: { datatype: "number" },
            b: { datatype: "string" },
            c: { datatype: "boolean" },
            d: { datatype: "number" },
            f: { datatype: "string" },
          },
        },
      ]);
    });

    it("can skip over null values", () => {
      expect(
        determineColumnTypes(
          [
            {
              col: null,
            },
            {
              col: 123,
            },
          ],
          new Map(),
        ),
      ).toEqual([{ column: "col", datatype: "number" }]);
    });

    it("detects JSON objects in addition to strings", () => {
      expect(
        determineColumnTypes(
          [
            {
              x: { a: 123, b: "hello", c: false, d: null, e: null },
            },
            {
              x: { d: 123, f: "foo" },
            },
          ],
          new Map(),
        ),
      ).toEqual([
        {
          column: "x",
          datatype: "json",
          jsonFields: {
            a: { datatype: "number" },
            b: { datatype: "string" },
            c: { datatype: "boolean" },
            d: { datatype: "number" },
            f: { datatype: "string" },
          },
        },
      ]);
    });

    it("detects Date objects as datatype date", () => {
      expect(
        determineColumnTypes(
          [
            {
              d: new Date(),
            },
          ],
          new Map(),
        ),
      ).toEqual([{ column: "d", datatype: "date" }]);
    });

    it("detects other non-plain objects as 'other'", () => {
      expect(
        determineColumnTypes(
          [
            {
              d: new Map(),
            },
          ],
          new Map(),
        ),
      ).toEqual([{ column: "d", datatype: "other" }]);
    });

    it("refines string type to json when values are JSON strings", () => {
      expect(
        determineColumnTypes(
          [
            {
              payload: JSON.stringify({ a: 1, b: "x" }),
            },
            {
              payload: JSON.stringify({ b: "y", c: false }),
            },
          ],
          new Map([["payload", "string"]]),
        ),
      ).toEqual([
        {
          column: "payload",
          datatype: "json",
          jsonFields: {
            a: { datatype: "number" },
            b: { datatype: "string" },
            c: { datatype: "boolean" },
          },
        },
      ]);
    });

    it("flattens nested JSON objects into dotted fields", () => {
      expect(
        determineColumnTypes(
          [{ props: { address: { city: "Paris", zip: 75 } } }],
          new Map(),
        ),
      ).toEqual([
        {
          column: "props",
          datatype: "json",
          jsonFields: {
            "address.city": { datatype: "string" },
            "address.zip": { datatype: "number" },
          },
        },
      ]);
    });
  });
});

describe("getColumnByName", () => {
  it("returns an exact-case match", () => {
    const map = new Map([["browserFamily", "string"]]);
    expect(getColumnByName(map, "browserFamily")).toEqual("string");
  });

  it("matches regardless of case in either direction", () => {
    const lowered = new Map([["browserfamily", "string"]]);
    expect(getColumnByName(lowered, "browserFamily")).toEqual("string");

    const uppered = new Map([["BROWSERFAMILY", "string"]]);
    expect(getColumnByName(uppered, "browserFamily")).toEqual("string");
  });

  it("returns undefined when the key is absent", () => {
    const map = new Map([["country", "string"]]);
    expect(getColumnByName(map, "browserFamily")).toBeUndefined();
  });

  it("prefers the exact-case entry when both cases exist", () => {
    const map = new Map([
      ["userId", "number"],
      ["userid", "string"],
    ]);
    expect(getColumnByName(map, "userid")).toEqual("string");
  });

  it("does not fall back to a differently-cased key when caseSensitive", () => {
    const map = new Map([["browserfamily", "string"]]);
    expect(getColumnByName(map, "browserFamily", true)).toBeUndefined();
    expect(getColumnByName(map, "browserfamily", true)).toEqual("string");
  });
});

describe("columnNamesMatch", () => {
  it("matches case-insensitively by default", () => {
    expect(columnNamesMatch("browserFamily", "browserfamily")).toBe(true);
    expect(columnNamesMatch("userId", "USERID")).toBe(true);
    expect(columnNamesMatch("userId", "country")).toBe(false);
  });

  it("requires an exact match when caseSensitive", () => {
    expect(columnNamesMatch("userId", "userid", true)).toBe(false);
    expect(columnNamesMatch("userId", "userId", true)).toBe(true);
  });
});

describe("mergeJsonFields", () => {
  const field = (datatype: FactTableColumnType) => ({ datatype });

  it("adds genuinely new fields and reports the change", () => {
    const { fields, changed } = mergeJsonFields(
      { userId: field("string") },
      {
        source: "sampledValues",
        fields: { userId: field("string"), country: field("string") },
      },
      false,
    );
    expect(changed).toBe(true);
    expect(fields).toEqual({
      userId: field("string"),
      country: field("string"),
    });
  });

  it("reconciles schema fields under the integration's casing rules", () => {
    const { fields, changed } = mergeJsonFields(
      { userid: field("number") },
      {
        source: "querySchema",
        fields: { userId: field("number") },
      },
      false,
    );
    expect(changed).toBe(false);
    expect(fields).toEqual({ userid: field("number") });
  });

  it("keeps the existing entry and its datatype when a field recurs", () => {
    const { fields, changed } = mergeJsonFields(
      { userId: field("number") },
      {
        source: "sampledValues",
        fields: { userId: field("string") },
      },
      false,
    );
    expect(changed).toBe(false);
    expect(fields).toEqual({ userId: field("number") });
  });

  it("treats a casing-only difference as new when caseSensitive", () => {
    const { fields, changed } = mergeJsonFields(
      { userid: field("string") },
      {
        source: "querySchema",
        fields: { userId: field("string") },
      },
      true,
    );
    expect(changed).toBe(true);
    expect(fields).toEqual({
      userid: field("string"),
      userId: field("string"),
    });
  });

  it("handles an absent existing set", () => {
    const { fields, changed } = mergeJsonFields(
      undefined,
      {
        source: "sampledValues",
        fields: { userId: field("string") },
      },
      false,
    );
    expect(changed).toBe(true);
    expect(fields).toEqual({ userId: field("string") });
  });

  it("keeps case-distinct fields inferred from JSON values", () => {
    const { fields, changed } = mergeJsonFields(
      { userId: field("number") },
      {
        source: "sampledValues",
        fields: { userid: field("number") },
      },
      false,
    );
    expect(changed).toBe(true);
    expect(fields).toEqual({
      userId: field("number"),
      userid: field("number"),
    });
  });

  it("does not mutate the existing object", () => {
    const existing = { userId: field("string") };
    mergeJsonFields(
      existing,
      {
        source: "sampledValues",
        fields: { country: field("string") },
      },
      false,
    );
    expect(existing).toEqual({ userId: field("string") });
  });
});

describe("getHost", () => {
  it("works as expected", () => {
    expect(getHost("http://localhost", 8080)).toEqual("http://localhost:8080");
    expect(getHost("https://localhost", 8080)).toEqual(
      "https://localhost:8080",
    );
  });
  it("prefers port in url", () => {
    expect(getHost("http://localhost:8888", 8080)).toEqual(
      "http://localhost:8888",
    );
  });
  it("tries best if URL is malformed", () => {
    expect(getHost("localhost", 8080)).toEqual("http://localhost:8080");
  });
});
