import { DELETED_PHASE } from "shared/experiments";
import type { DataSourceInterfaceWithParams } from "shared/types/datasource";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import type { RowFilter } from "shared/types/fact-table";
import type { SavedExperimentExposurePopulationStep } from "shared/validators";
import type { FactTableSourceDraft } from "@/components/Populations/populationUtils";
import { resolveExperimentSource } from "@/components/Populations/sources/experimentSource";
import { resolveFactTableSource } from "@/components/Populations/sources/factTableSource";

describe("resolveFactTableSource", () => {
  const factTable = {
    id: "ftb_events",
    name: "Events",
    datasource: "ds_1",
    userIdTypes: ["user_id", "device_id"],
    columns: [],
    filters: [],
    projects: ["prj_a"],
  } as unknown as Parameters<typeof resolveFactTableSource>[1]["factTable"];
  const loaded = {
    factTable,
    listedFactTable: { name: "Events", projects: ["prj_a"] },
    thresholdOpen: false,
  };
  const draft: FactTableSourceDraft = {
    datasource: "ds_1",
    factTableId: "ftb_events",
    rowFilters: [{ operator: "=", column: "country", values: ["US"] }],
    aggregateFilterColumn: "",
    aggregateFilter: "",
  };
  const unfinishedFilter: RowFilter = { operator: "=", column: "", values: [] };

  it("asks for a Data Source before anything else", () => {
    expect(
      resolveFactTableSource(
        { ...draft, datasource: "", factTableId: "" },
        loaded,
      ),
    ).toEqual({
      datasourceId: null,
      todo: ["select a Data Source"],
      chosen: null,
    });
  });

  it("asks for a fact table once a Data Source is chosen", () => {
    expect(
      resolveFactTableSource({ ...draft, factTableId: "" }, loaded),
    ).toEqual({
      datasourceId: "ds_1",
      todo: ["select a fact table"],
      chosen: null,
    });
  });

  it("gives the step to save and the fact table's identifier types when finished", () => {
    const state = resolveFactTableSource(draft, loaded);
    expect(state.todo).toEqual([]);
    expect(state.chosen?.supportedIdTypes).toEqual(["user_id", "device_id"]);
    expect(state.chosen?.step).toEqual({
      source: { type: "factTable", factTableId: "ftb_events" },
      rowFilters: draft.rowFilters,
    });
    expect(state.chosen?.projectDependencies.factTables).toEqual([
      loaded.listedFactTable,
    ]);
  });

  it("gives no step to save while a row filter is unfinished, and checks the rules without it", () => {
    const state = resolveFactTableSource(
      { ...draft, rowFilters: [...draft.rowFilters, unfinishedFilter] },
      loaded,
    );
    expect(state.todo).toEqual(["finish or remove unfinished row filters"]);
    expect(state.chosen?.step).toBeNull();
    expect(state.chosen?.stepWithSource.step).toMatchObject({
      rowFilters: draft.rowFilters,
    });
  });

  it("gives no step to save while an open threshold has no amount", () => {
    const state = resolveFactTableSource(draft, {
      ...loaded,
      thresholdOpen: true,
    });
    expect(state.todo).toEqual(["enter a threshold amount"]);
    expect(state.chosen?.step).toBeNull();
  });

  it("leaves a deleted fact table to the rules, with no identifier types to offer", () => {
    const state = resolveFactTableSource(draft, {
      ...loaded,
      factTable: null,
      listedFactTable: null,
    });
    expect(state.todo).toEqual(["select another fact table"]);
    expect(state.chosen).toMatchObject({
      stepWithSource: { type: "factTable", factTable: null },
      supportedIdTypes: null,
      step: null,
    });
  });
});

describe("resolveExperimentSource", () => {
  const datasource = (id: string, identifierType: string) =>
    ({
      id,
      settings: {
        queries: {
          exposure: [
            {
              id: "assignments",
              name: "Assignments",
              userIdType: identifierType,
              query: "",
              dimensions: [],
            },
          ],
        },
      },
    }) as unknown as DataSourceInterfaceWithParams;
  const allDatasources = [
    datasource("ds_experiment", "user_id"),
    datasource("ds_saved", "device_id"),
  ];
  const datasourcesFor = (savedDatasourceId: string | null) => ({
    savedDatasourceId,
    getDatasourceById: (id: string) =>
      allDatasources.find((d) => d.id === id) ?? null,
  });
  const experiment = {
    id: "exp_1",
    name: "Checkout redesign",
    datasource: "ds_experiment",
    exposureQueryId: "assignments",
    phases: [{}, {}],
    variations: [],
  } as unknown as ExperimentInterfaceStringDates;
  const step: SavedExperimentExposurePopulationStep = {
    source: { type: "experimentExposure", experimentId: "exp_1" },
    phase: 1,
  };
  const loaded = { status: "loaded", selected: experiment } as const;

  it.each([
    { status: "loading", todo: "wait for the experiments to load" },
    { status: "failed", todo: "reload the experiments" },
  ] as const)(
    "doesn't judge the experiment while the experiments are $status",
    ({ status, todo }) => {
      expect(
        resolveExperimentSource(step, {
          experiments: { status },
          datasources: datasourcesFor("ds_saved"),
        }),
      ).toEqual({ datasourceId: "ds_saved", todo: [todo], chosen: null });
    },
  );

  it("asks for an experiment when none is chosen", () => {
    expect(
      resolveExperimentSource(
        { source: { type: "experimentExposure", experimentId: "" } },
        {
          experiments: { status: "loaded", selected: null },
          datasources: datasourcesFor(null),
        },
      ),
    ).toEqual({
      datasourceId: null,
      todo: ["select an experiment"],
      chosen: null,
    });
  });

  it("reads a new Population from its experiment's Data Source", () => {
    const state = resolveExperimentSource(step, {
      experiments: loaded,
      datasources: datasourcesFor(null),
    });
    expect(state.datasourceId).toBe("ds_experiment");
    expect(state.todo).toEqual([]);
    expect(state.chosen?.supportedIdTypes).toEqual(["user_id"]);
    expect(state.chosen?.step).toEqual(step);
  });

  it("keeps a saved Population on its own Data Source, where another Data Source's experiment has no identifier types", () => {
    const state = resolveExperimentSource(step, {
      experiments: loaded,
      datasources: datasourcesFor("ds_saved"),
    });
    expect(state.datasourceId).toBe("ds_saved");
    expect(state.chosen?.supportedIdTypes).toEqual([]);
  });

  it("gives no step to save while the pinned phase is deleted", () => {
    const state = resolveExperimentSource(
      { ...step, phase: DELETED_PHASE },
      { experiments: loaded, datasources: datasourcesFor(null) },
    );
    expect(state.todo).toEqual(["choose another phase"]);
    expect(state.chosen?.step).toBeNull();
    expect(state.chosen?.stepWithSource.step).toMatchObject({
      phase: DELETED_PHASE,
    });
  });

  it("asks for another experiment when the deleted phase was its last", () => {
    const state = resolveExperimentSource(
      { ...step, phase: DELETED_PHASE },
      {
        experiments: {
          status: "loaded",
          selected: { ...experiment, phases: [] },
        },
        datasources: datasourcesFor(null),
      },
    );
    expect(state.todo).toEqual(["select another experiment"]);
  });

  it("leaves a deleted experiment to the rules, with no identifier types to offer", () => {
    const state = resolveExperimentSource(step, {
      experiments: { status: "loaded", selected: null },
      datasources: datasourcesFor("ds_saved"),
    });
    expect(state.datasourceId).toBe("ds_saved");
    expect(state.todo).toEqual(["select another experiment"]);
    expect(state.chosen).toMatchObject({
      stepWithSource: { type: "experimentExposure", experiment: null },
      supportedIdTypes: null,
      step: null,
    });
  });
});
