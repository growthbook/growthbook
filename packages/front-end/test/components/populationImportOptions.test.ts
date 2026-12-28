import {
  findPopulationStepSourcesIn,
  splitPopulationStepsByType,
  type PopulationRuleExperiment,
  type PopulationRuleFactTable,
} from "shared/populations";
import type { DataSourceType } from "shared/types/datasource";
import {
  getRejectedCandidateSteps,
  getPopulationImportCandidates,
  getPopulationImportOptions,
} from "@/components/SavedGroups/populationImportOptions";
import { getExperimentStepSourcesStatus } from "@/hooks/usePopulationStepSources";
import { getFactTableIdsToLoadInFull } from "@/hooks/usePopulationStepSources";

const datasource = {
  id: "ds_1",
  type: "postgres" as DataSourceType,
  properties: { queryLanguage: "sql" as const, maxColumns: 100 },
  settings: {
    userIdTypes: [
      { userIdType: "user_id", attributes: ["id"] },
      { userIdType: "anonymous_id", attributes: [] },
    ],
    queries: {
      exposure: [
        {
          id: "user_id",
          name: "Logged-in users",
          userIdType: "user_id",
          userIdTypes: ["user_id"],
          query: "SELECT * FROM viewed",
          dimensions: [],
        },
      ],
    },
  },
};
const experiment: PopulationRuleExperiment = {
  id: "exp_1",
  type: "standard",
  datasource: "ds_1",
  phases: [
    { dateStarted: "2026-01-05T10:00:00.000Z" },
    {
      dateStarted: "2026-02-01T10:00:00.000Z",
      dateEnded: "2026-03-01T10:00:00.000Z",
    },
  ],
  variations: [],
  exposureQueryId: "user_id",
};
const sources = (
  factTables: PopulationRuleFactTable[],
  experiments: PopulationRuleExperiment[] = [],
) => findPopulationStepSourcesIn({ factTables, experiments });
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

describe("a Population's import identifier types", () => {
  const units = (
    saved: ReturnType<typeof population>,
    factTables: PopulationRuleFactTable[],
  ) =>
    getPopulationImportOptions({
      candidates: [
        {
          population: { ...saved, name: "Population" },
          datasource: { ...datasource, projects: [] },
        },
      ],
      attributeKey: "id",
      sources: sources(factTables),
      now: new Date(),
    }).flatMap((option) => option.units);

  it("offers only the identifier types linked to the attribute", () => {
    expect(units(population(), [factTable])).toEqual(["user_id"]);
  });

  it("leaves out a Population whose Saved Filter was deleted", () => {
    // The server would refuse it, since the filter would drop out of the SQL
    expect(units(population("flt_deleted"), [factTable])).toEqual([]);
  });

  it("leaves out a Population whose Fact Table was deleted", () => {
    expect(units(population(), [])).toEqual([]);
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
        {
          ...named("pop_unreadable_experiment", "ds_1"),
          steps: [
            {
              source: {
                type: "experimentExposure",
                experimentId: "exp_private",
              },
            },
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
      sources: sources([factTable], [experiment]),
      now: new Date("2026-04-01T00:00:00.000Z"),
    });

    expect(options.map((o) => [o.population.id, o.units])).toEqual([
      ["pop_ok", ["user_id"]],
      ["pop_experiment", ["user_id"]],
    ]);
  });

  it("starts an experiment Population on its phase's dates", () => {
    const options = getPopulationImportOptions({
      candidates: [
        {
          datasource: importable,
          population: {
            ...named("pop_experiment", "ds_1"),
            steps: [
              {
                source: { type: "experimentExposure", experimentId: "exp_1" },
                phase: 1,
              },
            ],
          },
        },
        { datasource: importable, population: named("pop_ok", "ds_1") },
      ],
      attributeKey: "id",
      sources: sources([factTable], [experiment]),
      now: new Date("2026-04-01T00:00:00.000Z"),
    });

    expect(options.map((o) => o.dateRangeRule)).toEqual([
      {
        type: "experimentPhase",
        dateRange: {
          predefined: "customDateRange",
          startDate: "2026-02-01T10:00:00.000Z",
          endDate: "2026-03-01T10:00:00.000Z",
        },
      },
      { type: "userChosen", defaultDateRange: { predefined: "last30Days" } },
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

describe("the Fact Tables loaded in full for import candidates", () => {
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
  const idsToLoadInFull = (
    candidates: ReturnType<typeof candidate>[],
    knownIds: string[],
  ) =>
    getFactTableIdsToLoadInFull(
      splitPopulationStepsByType(
        getRejectedCandidateSteps({
          candidates,
          attributeKey: "id",
          sources: sources(knownIds.map(known)),
        }),
      ).factTable,
      (id) => knownIds.includes(id),
    );

  it("fetches each known table once, up to the endpoint's limit", () => {
    const candidates = Array.from({ length: 60 }, (_, i) =>
      candidate(`pop_${i}`, [`ft_${i}`, "ft_shared"], true),
    );
    const ids = idsToLoadInFull(candidates, [
      "ft_shared",
      // ft_0 was deleted, so fetching it can't help
      ...Array.from({ length: 59 }, (_, i) => `ft_${i + 1}`),
    ]);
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
      idsToLoadInFull(candidates, [
        "ft_json",
        ...Array.from({ length: 50 }, (_, i) => `ft_${i}`),
      ]),
    ).toEqual(["ft_json"]);
  });
});

describe("getExperimentStepSourcesStatus", () => {
  it("stays ready when a refresh fails after experiments loaded", () => {
    expect(
      getExperimentStepSourcesStatus({
        needed: true,
        hasLoaded: true,
        failed: true,
      }),
    ).toBe("ready");
  });

  it("fails when the request failed with nothing loaded", () => {
    expect(
      getExperimentStepSourcesStatus({
        needed: true,
        hasLoaded: false,
        failed: true,
      }),
    ).toBe("failed");
  });
});
