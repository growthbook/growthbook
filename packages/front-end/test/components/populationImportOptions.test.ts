import type { PopulationRuleFactTable } from "shared/populations";
import type { DataSourceType } from "shared/types/datasource";
import {
  getFactTableIdsToFetch,
  getPopulationImportCandidates,
  getPopulationImportOptions,
  getPopulationImportUnits,
} from "@/components/SavedGroups/populationImportOptions";

const datasource = {
  id: "ds_1",
  type: "postgres" as DataSourceType,
  properties: { queryLanguage: "sql" as const, maxColumns: 100 },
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
    ).toEqual(["user_id"]);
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
    ).toEqual([]);
  });

  it("leaves out a Population whose Fact Table was deleted", () => {
    expect(
      getPopulationImportUnits({
        population: population(),
        datasource,
        attributeKey: "id",
        getFactTableById: () => null,
      }),
    ).toEqual([]);
  });
});

describe("getPopulationImportOptions", () => {
  const importable = { ...datasource, projects: [] };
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
      type: "athena" as const,
    },
    ds_private: { ...importable, id: "ds_private" },
  };

  it("lists only the Populations the server would import", () => {
    const candidates = getPopulationImportCandidates({
      populations: [
        named("pop_ok", "ds_1"),
        named("pop_athena", "ds_athena"),
        named("pop_private", "ds_private"),
        named("pop_broken", "ds_1", "flt_deleted"),
        named("pop_deleted_ds", "ds_deleted"),
        {
          ...named("pop_experiment", "ds_1"),
          steps: [
            { source: { type: "experimentExposure", experimentId: "exp_1" } },
          ],
        },
      ],
      groupProjects: [],
      getDatasourceById: (id) => datasources[id] ?? null,
      canQuery: (ds) => ds !== datasources.ds_private,
      attributeKey: "id",
    });
    const options = getPopulationImportOptions({
      candidates,
      attributeKey: "id",
      getFactTableById: () => factTable,
    });

    expect(options.map((o) => [o.population.id, o.units])).toEqual([
      ["pop_ok", ["user_id"]],
    ]);
  });

  it("skips Populations with no identifier type linked to the attribute", () => {
    const candidates = getPopulationImportCandidates({
      populations: [named("pop_ok", "ds_1")],
      groupProjects: [],
      getDatasourceById: (id) => datasources[id] ?? null,
      canQuery: () => true,
      attributeKey: "company",
    });
    expect(candidates).toEqual([]);
  });

  it("lists only Populations in every Project the group is in", () => {
    const candidates = getPopulationImportCandidates({
      populations: [
        { ...named("pop_all", "ds_1"), projects: [] },
        { ...named("pop_both", "ds_1"), projects: ["prj_a", "prj_b"] },
        { ...named("pop_a", "ds_1"), projects: ["prj_a"] },
        { ...named("pop_other", "ds_1"), projects: ["prj_c"] },
      ],
      groupProjects: ["prj_a", "prj_b"],
      getDatasourceById: (id) => datasources[id] ?? null,
      canQuery: () => true,
      attributeKey: "id",
    });
    expect(candidates.map((c) => c.population.id)).toEqual([
      "pop_all",
      "pop_both",
    ]);
  });

  it("lists only Populations in all Projects for a group in all Projects", () => {
    const candidates = getPopulationImportCandidates({
      populations: [
        { ...named("pop_all", "ds_1"), projects: [] },
        { ...named("pop_a", "ds_1"), projects: ["prj_a"] },
      ],
      groupProjects: [],
      getDatasourceById: (id) => datasources[id] ?? null,
      canQuery: () => true,
      attributeKey: "id",
    });
    expect(candidates.map((c) => c.population.id)).toEqual(["pop_all"]);
  });
});

describe("getFactTableIdsToFetch", () => {
  const candidate = (
    id: string,
    factTableIds: string[],
    rejected: boolean,
  ) => ({
    datasource: { ...datasource, projects: [] },
    population: {
      ...population(),
      id,
      name: id,
      steps: factTableIds.map((factTableId) => ({
        source: { type: "factTable" as const, factTableId },
        // A filter the definitions can't vouch for, as with a JSON sub-field
        rowFilters: rejected
          ? [{ operator: "saved_filter" as const, values: ["flt_unknown"] }]
          : [],
      })),
    },
  });
  const known = (id: string) => ({ ...factTable, id });

  it("fetches each known table once, up to the endpoint's limit", () => {
    const candidates = Array.from({ length: 60 }, (_, i) =>
      candidate(`pop_${i}`, [`ft_${i}`, "ft_shared"], true),
    );
    const ids = getFactTableIdsToFetch({
      candidates,
      attributeKey: "id",
      // ft_0 was deleted, so fetching it can't help
      getFactTableById: (id) => (id === "ft_0" ? null : known(id)),
    });
    expect(ids).toHaveLength(50);
    expect(new Set(ids).size).toBe(50);
    expect(ids).not.toContain("ft_0");
    expect(ids).toContain("ft_shared");
  });

  it("spends the limit only on Populations the definitions reject", () => {
    const candidates = [
      ...Array.from({ length: 50 }, (_, i) =>
        candidate(`pop_${i}`, [`ft_${i}`], false),
      ),
      candidate("pop_json", ["ft_json"], true),
    ];
    expect(
      getFactTableIdsToFetch({
        candidates,
        attributeKey: "id",
        getFactTableById: known,
      }),
    ).toEqual(["ft_json"]);
  });
});
