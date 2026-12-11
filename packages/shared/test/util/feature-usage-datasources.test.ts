import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import {
  dataSourceEnvironmentsFromForwarder,
  getDataSourceEnvironments,
  getDefaultFeatureUsageDataSource,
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
