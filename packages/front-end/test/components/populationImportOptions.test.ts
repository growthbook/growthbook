import type { PopulationRuleFactTable } from "shared/populations";
import {
  getFactTableIdsToRecheck,
  getPopulationImportOptions,
  getPopulationImportUnits,
} from "@/components/SavedGroups/populationImportOptions";

const datasource = {
  id: "ds_1",
  type: "postgres" as const,
  settings: {
    userIdTypes: [
      { userIdType: "user_id", attributes: ["id"] },
      { userIdType: "anonymous_id", attributes: [] },
    ],
  },
};
const factTable: PopulationRuleFactTable = {
  id: "ft_1",
  datasource: "ds_1",
  userIdTypes: ["user_id", "anonymous_id"],
  columns: [],
  filters: [],
};
const population = (savedFilterId?: string) => ({
  id: "pop_1",
  datasource: "ds_1",
  userIdTypes: ["user_id", "anonymous_id"],
  steps: [
    {
      source: { type: "factTable" as const, factTableId: "ft_1" },
      rowFilters: savedFilterId
        ? [{ operator: "saved_filter" as const, values: [savedFilterId] }]
        : [],
    },
  ],
});

describe("getPopulationImportUnits", () => {
  it("offers only the identifier types linked to the attribute", () => {
    expect(
      getPopulationImportUnits({
        population: population(),
        datasource,
        attributeKey: "id",
        getFactTableById: () => factTable,
      }),
    ).toEqual({ units: ["user_id"], excluded: null });
  });

  it("leaves out a Population whose Saved Filter was deleted", () => {
    // The server would refuse it, since the filter would drop out of the SQL
    expect(
      getPopulationImportUnits({
        population: population("flt_deleted"),
        datasource,
        attributeKey: "id",
        getFactTableById: () => factTable,
      }),
    ).toEqual({ units: [], excluded: "broken" });
  });

  it("leaves out a Population whose Fact Table was deleted", () => {
    expect(
      getPopulationImportUnits({
        population: population(),
        datasource,
        attributeKey: "id",
        getFactTableById: () => null,
      }),
    ).toEqual({ units: [], excluded: "broken" });
  });

  it("says when no identifier type is linked", () => {
    expect(
      getPopulationImportUnits({
        population: population(),
        datasource,
        attributeKey: "company",
        getFactTableById: () => factTable,
      }),
    ).toEqual({ units: [], excluded: "link" });
  });
});

describe("getPopulationImportOptions", () => {
  const importable = {
    ...datasource,
    projects: [],
    properties: {
      queryLanguage: "sql" as const,
      maxColumns: 100,
      supportsWarehouseImports: true,
    },
  };
  const named = (id: string, datasourceId: string, savedFilterId?: string) => ({
    ...population(savedFilterId),
    id,
    name: id,
    datasource: datasourceId,
  });
  const datasources: Record<string, typeof importable> = {
    ds_1: importable,
    ds_athena: {
      ...importable,
      id: "ds_athena",
      properties: { ...importable.properties, supportsWarehouseImports: false },
    },
    ds_private: { ...importable, id: "ds_private" },
  };

  it("lists the importable Populations and counts the rest by why", () => {
    const { options, hidden } = getPopulationImportOptions({
      populations: [
        named("pop_ok", "ds_1"),
        named("pop_athena", "ds_athena"),
        named("pop_private", "ds_private"),
        named("pop_broken", "ds_1", "flt_deleted"),
        named("pop_deleted_ds", "ds_deleted"),
      ],
      getDatasourceById: (id) => datasources[id] ?? null,
      canQuery: (ds) => ds !== datasources.ds_private,
      attributeKey: "id",
      getFactTableById: () => factTable,
    });

    expect(options.map((o) => [o.population.id, o.units])).toEqual([
      ["pop_ok", ["user_id"]],
    ]);
    expect(hidden.counts).toEqual({ unsupported: 1, permission: 1, link: 0 });
    expect(hidden.broken.map((p) => p.id)).toEqual(["pop_broken"]);
  });

  it("counts a Population with no linked identifier type", () => {
    const { options, hidden } = getPopulationImportOptions({
      populations: [named("pop_1", "ds_1")],
      getDatasourceById: (id) => datasources[id] ?? null,
      canQuery: () => true,
      attributeKey: "company",
      getFactTableById: () => factTable,
    });
    expect(options).toEqual([]);
    expect(hidden.counts.link).toBe(1);
  });
});

describe("getFactTableIdsToRecheck", () => {
  it("fetches each known table once, up to the endpoint's limit", () => {
    const broken = Array.from({ length: 60 }, (_, i) => ({
      ...population(),
      name: `pop_${i}`,
      steps: [
        {
          source: { type: "factTable" as const, factTableId: `ft_${i}` },
          rowFilters: [],
        },
        // Shared by every Population
        {
          source: { type: "factTable" as const, factTableId: "ft_shared" },
          rowFilters: [],
        },
      ],
    }));
    const ids = getFactTableIdsToRecheck(broken, (id) =>
      // ft_0 was deleted, so fetching it can't help
      id === "ft_0" ? null : { ...factTable, id },
    );
    expect(ids).toHaveLength(50);
    expect(new Set(ids).size).toBe(50);
    expect(ids).not.toContain("ft_0");
    expect(ids).toContain("ft_shared");
  });
});
