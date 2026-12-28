import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import {
  dataSourceEnvironmentsFromForwarder,
  getDataSourceEnvironments,
  getDataSourceServedEnvironments,
  getDefaultFeatureUsageDataSource,
  getDefaultFeatureUsageSelection,
  getEnvironmentDataSources,
  getFeatureUsageDataSources,
  isFeatureUsageDataSource,
} from "../../src/util/feature-usage-datasources";
import { buildManagedWarehouseFeatureUsageQuery } from "../../src/util/managedWarehouse";

type Candidate = Pick<
  DataSourceInterfaceWithParams,
  "id" | "type" | "settings" | "projects"
>;

const withQuery = (id: string): Candidate => ({
  id,
  type: "postgres",
  settings: { queries: { featureUsage: [{ id: "fuq", query: "SELECT 1" }] } },
});
const withoutQuery = (id: string): Candidate => ({
  id,
  type: "postgres",
  settings: {},
});
// As read from the database, with its built feature usage query
const managed = (id: string, awaitingProvisioning = false): Candidate => ({
  id,
  type: "growthbook_clickhouse",
  settings: {
    ...(awaitingProvisioning
      ? ({ hasBeenProvisioned: false } as Candidate["settings"])
      : {}),
    queries: { featureUsage: [buildManagedWarehouseFeatureUsageQuery({})] },
  },
});

describe("getFeatureUsageDataSources", () => {
  it("keeps Data Sources with a feature usage query and the Managed Warehouse", () => {
    const result = getFeatureUsageDataSources(
      [withQuery("a"), withoutQuery("b"), managed("c")],
      undefined,
    );
    expect(result.map((d) => d.id)).toEqual(["a", "c"]);
  });

  it("drops Data Sources outside the flag's Project", () => {
    const result = getFeatureUsageDataSources(
      [
        { ...withQuery("a"), projects: ["prj_1"] },
        { ...withQuery("b"), projects: ["prj_2"] },
        withQuery("c"),
      ],
      "prj_1",
    );
    expect(result.map((d) => d.id)).toEqual(["a", "c"]);
  });
});

describe("isFeatureUsageDataSource", () => {
  it("rejects a Data Source without a feature usage query", () => {
    expect(isFeatureUsageDataSource(withoutQuery("a"), undefined)).toBe(false);
  });

  it("rejects a Data Source in another Project", () => {
    expect(
      isFeatureUsageDataSource(
        { ...managed("a"), projects: ["prj_2"] },
        "prj_1",
      ),
    ).toBe(false);
  });

  it("accepts a Data Source in all Projects for a flag in a Project", () => {
    expect(isFeatureUsageDataSource(withQuery("a"), "prj_1")).toBe(true);
  });
});

describe("getDefaultFeatureUsageDataSource", () => {
  it("prefers the org default when it qualifies", () => {
    expect(
      getDefaultFeatureUsageDataSource([withQuery("a"), withQuery("b")], "b")
        ?.id,
    ).toBe("b");
  });

  it("falls back to the first candidate", () => {
    expect(
      getDefaultFeatureUsageDataSource([withQuery("a"), withQuery("b")], "x")
        ?.id,
    ).toBe("a");
  });

  it("skips a Managed Warehouse that can't be queried yet", () => {
    expect(
      getDefaultFeatureUsageDataSource([managed("a", true), withQuery("b")])
        ?.id,
    ).toBe("b");
  });

  it("still returns an unavailable Managed Warehouse when it's the only one", () => {
    expect(getDefaultFeatureUsageDataSource([managed("a", true)])?.id).toBe(
      "a",
    );
  });

  it("returns nothing without candidates", () => {
    expect(getDefaultFeatureUsageDataSource([])).toBeUndefined();
  });
});

describe("getDataSourceEnvironments", () => {
  it("reads the Data Source's own environments", () => {
    const ds = { environments: ["production"], eventForwarderConfig: null };
    expect(getDataSourceEnvironments(ds)).toEqual(["production"]);
    expect(dataSourceEnvironmentsFromForwarder(ds)).toBe(false);
  });

  it("treats a missing list as any environment", () => {
    expect(getDataSourceEnvironments({})).toEqual([]);
  });

  it("uses the Event Forwarder's environments when there is one", () => {
    const ds = {
      environments: ["dev"],
      eventForwarderConfig: {
        environments: ["staging"],
      } as DataSourceInterfaceWithParams["eventForwarderConfig"],
    };
    expect(getDataSourceEnvironments(ds)).toEqual(["staging"]);
    expect(dataSourceEnvironmentsFromForwarder(ds)).toBe(true);
  });
});

const holding = (id: string, environments: string[]) => ({
  ...withQuery(id),
  environments,
});

describe("getDataSourceServedEnvironments", () => {
  const envs = ["production", "staging", "dev"];

  it("serves the environments a Data Source lists", () => {
    expect(
      getDataSourceServedEnvironments(holding("prod_ds", ["production"]), envs),
    ).toEqual(["production"]);
  });

  it("serves every environment when a Data Source lists none", () => {
    expect(getDataSourceServedEnvironments(holding("any", []), envs)).toEqual(
      envs,
    );
  });

  it("serves every environment when it lists only deleted ones", () => {
    expect(
      getDataSourceServedEnvironments(holding("old", ["old-env"]), envs),
    ).toEqual(envs);
  });
});

describe("getEnvironmentDataSources", () => {
  it("prefers a Data Source that lists the environment over one that holds any", () => {
    const homes = getEnvironmentDataSources(
      [managed("mw"), holding("prod_ds", ["production"])],
      ["production", "dev"],
    );
    expect(homes.get("production")?.id).toBe("prod_ds");
    expect(homes.get("dev")?.id).toBe("mw");
  });

  it("breaks a tie with the org default, then the first", () => {
    const candidates = [
      holding("a", ["production"]),
      holding("b", ["production"]),
    ];
    expect(
      getEnvironmentDataSources(candidates, ["production"], "b").get(
        "production",
      )?.id,
    ).toBe("b");
    expect(
      getEnvironmentDataSources(candidates, ["production"]).get("production")
        ?.id,
    ).toBe("a");
  });

  it("leaves out an environment no Data Source holds", () => {
    const homes = getEnvironmentDataSources(
      [holding("a", ["production"])],
      ["production", "dev"],
    );
    expect(homes.has("dev")).toBe(false);
  });

  it("treats a list of only deleted environments as any environment", () => {
    const homes = getEnvironmentDataSources(
      [holding("old", ["old-env"])],
      ["production"],
    );
    expect(homes.get("production")?.id).toBe("old");
  });
});

describe("getDefaultFeatureUsageSelection", () => {
  it("picks the production environments", () => {
    const selection = getDefaultFeatureUsageSelection(
      [managed("mw")],
      [{ id: "production" }, { id: "dev" }, { id: "staging" }],
    );
    expect(selection?.datasource.id).toBe("mw");
    expect(selection?.environments).toEqual(["production"]);
  });

  it("follows each environment's production flag over its id", () => {
    const selection = getDefaultFeatureUsageSelection(
      [managed("mw")],
      [
        { id: "production", isProduction: false },
        { id: "live", isProduction: true },
        { id: "dev" },
      ],
    );
    expect(selection?.environments).toEqual(["live"]);
  });

  it("uses the Data Source that holds the most production environments", () => {
    const selection = getDefaultFeatureUsageSelection(
      [holding("eu", ["prod_eu"]), holding("us", ["prod_us", "prod_ca"])],
      [{ id: "prod_eu" }, { id: "prod_us" }, { id: "prod_ca" }],
    );
    expect(selection?.datasource.id).toBe("us");
    expect(selection?.environments).toEqual(["prod_us", "prod_ca"]);
  });

  it("breaks a production tie with the org default", () => {
    const selection = getDefaultFeatureUsageSelection(
      [holding("eu", ["prod_eu"]), holding("us", ["prod_us"])],
      [{ id: "prod_eu" }, { id: "prod_us" }],
      "us",
    );
    expect(selection?.datasource.id).toBe("us");
  });

  it("shows every environment of the default Data Source without a production one", () => {
    const selection = getDefaultFeatureUsageSelection(
      [holding("a", ["dev", "staging"]), holding("b", ["test"])],
      [{ id: "dev" }, { id: "staging" }, { id: "test" }],
      "a",
    );
    expect(selection?.datasource.id).toBe("a");
    expect(selection?.environments).toEqual(["dev", "staging"]);
  });

  it("falls back to the default Data Source's environments when others list them all", () => {
    const selection = getDefaultFeatureUsageSelection(
      [holding("a", []), holding("b", ["dev"]), holding("c", ["staging"])],
      [{ id: "dev" }, { id: "staging" }],
      "a",
    );
    expect(selection?.datasource.id).toBe("a");
    expect(selection?.environments).toEqual(["dev", "staging"]);
  });

  it("returns nothing without candidates", () => {
    expect(
      getDefaultFeatureUsageSelection([], [{ id: "production" }]),
    ).toBeNull();
  });
});
