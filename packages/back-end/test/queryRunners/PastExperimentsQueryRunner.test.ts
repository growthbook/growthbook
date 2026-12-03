import { PastExperimentResult } from "shared/types/integrations";
import { PastExperiment } from "shared/types/past-experiments";
import {
  getPastExperimentsWatermark,
  getReadablePastExperiments,
  mergePastExperimentResults,
  rollupPastExperimentQueryStatus,
  withCountedIdentifierTypes,
} from "back-end/src/queryRunners/PastExperimentsQueryRunner";

function row(
  overrides: Partial<PastExperiment> &
    Pick<PastExperiment, "trackingKey" | "exposureQueryId">,
): PastExperiment {
  return {
    experimentName: overrides.trackingKey,
    variationKeys: ["0", "1"],
    variationNames: ["Control", "Treatment"],
    numVariations: 2,
    weights: [0.5, 0.5],
    users: 100,
    startDate: new Date("2024-01-01"),
    endDate: new Date("2024-01-10"),
    latestData: new Date("2024-01-10"),
    ...overrides,
  };
}

function result(
  exposureQueryId: string,
  trackingKey: string,
  mergeResults: boolean,
): PastExperimentResult {
  return {
    exposureQueryId,
    identifierTypes: ["anonymous_id"],
    from: new Date("2024-01-11"),
    mergeResults,
    experiments: [
      {
        exposureQueryId,
        identifierType: "anonymous_id",
        experiment_id: trackingKey,
        experiment_name: trackingKey,
        variation_id: "1",
        variation_name: "Treatment",
        users: 100,
        start_date: new Date("2024-01-11"),
        end_date: new Date("2024-01-20"),
        latest_data: new Date("2024-01-20"),
        start_of_range: false,
      },
    ],
  };
}

const runStarted = new Date("2024-01-21");

function queries(...ids: string[]) {
  return ids.map((id) => ({
    id,
    userIdType: "anonymous_id",
    userIdTypes: ["anonymous_id"],
  }));
}

describe("mergePastExperimentResults", () => {
  it("skips rows tracked under a QA override's key", () => {
    const { experiments } = mergePastExperimentResults({
      previous: {},
      results: [
        result("eq_1", "checkout::gb-qa", false),
        result("eq_1", "checkout", false),
        result("eq_1", "legacy::qa", false),
      ],
      exposureQueries: queries("eq_1"),
      runStarted,
    });

    expect(experiments.map((e) => e.trackingKey).sort()).toEqual([
      "checkout",
      "legacy::qa",
    ]);
  });

  it("merges normalized stored weights using user counts", () => {
    const { experiments } = mergePastExperimentResults({
      previous: {
        experiments: [
          row({
            trackingKey: "exp_1",
            exposureQueryId: "eq_1",
            weights: [0.9, 0.1],
          }),
        ],
      },
      results: [result("eq_1", "exp_1", true)],
      exposureQueries: queries("eq_1"),
      runStarted,
    });

    expect(experiments).toHaveLength(1);
    expect(experiments[0].users).toBe(200);
    // Existing [0.9, 0.1] over 100 users => [90, 10], then +100 on variation 1
    // gives [90, 110] => [0.45, 0.55] after rounding/normalization.
    expect(experiments[0].weights).toEqual([0.45, 0.55]);
  });

  it("merges into rows from before identifiers were recorded", () => {
    const { experiments, exposureQueryRuns } = mergePastExperimentResults({
      // Counted on the query's legacy identifier, but not labeled
      previous: {
        experiments: [row({ trackingKey: "exp_1", exposureQueryId: "eq_1" })],
        config: { start: new Date("2023-06-01"), end: new Date("2024-01-10") },
      },
      results: [result("eq_1", "exp_1", true)],
      exposureQueries: queries("eq_1"),
      runStarted,
    });

    expect(
      experiments.map((e) => [e.trackingKey, e.identifierType, e.users]),
    ).toEqual([["exp_1", "anonymous_id", 200]]);
    expect(exposureQueryRuns).toEqual([
      {
        exposureQueryId: "eq_1",
        identifierTypes: ["anonymous_id"],
        // The old rows go back to the record's start
        start: new Date("2023-06-01"),
        lastRunAt: runStarted,
      },
    ]);
  });

  it("keeps each identifier's counts in its own row", () => {
    const counted = result("eq_1", "exp_1", false);
    counted.experiments = [
      { ...counted.experiments[0], identifierType: "anonymous_id", users: 300 },
      { ...counted.experiments[0], identifierType: "user_id", users: 120 },
    ];

    const { experiments } = mergePastExperimentResults({
      previous: {},
      results: [counted],
      exposureQueries: queries("eq_1"),
      runStarted,
    });

    expect(
      experiments.map((e) => [e.trackingKey, e.identifierType, e.users]),
    ).toEqual([
      ["exp_1", "anonymous_id", 300],
      ["exp_1", "user_id", 120],
    ]);
  });

  it("only changes the assignment queries that ran", () => {
    const skippedRun = {
      exposureQueryId: "eq_skipped",
      identifierTypes: ["user_id"],
      start: new Date("2023-01-05"),
      lastRunAt: new Date("2024-01-05"),
    };
    const { experiments, exposureQueryRuns } = mergePastExperimentResults({
      previous: {
        experiments: [
          row({ trackingKey: "old", exposureQueryId: "eq_ran" }),
          row({ trackingKey: "kept", exposureQueryId: "eq_skipped" }),
          row({ trackingKey: "gone", exposureQueryId: "eq_deleted" }),
        ],
        exposureQueryRuns: [
          skippedRun,
          {
            exposureQueryId: "eq_deleted",
            identifierTypes: ["user_id"],
            start: new Date("2023-01-05"),
            lastRunAt: new Date("2024-01-05"),
          },
        ],
      },
      // A full rerun replaces the query's rows instead of merging into them.
      results: [result("eq_ran", "new", false)],
      exposureQueries: queries("eq_ran", "eq_skipped"),
      runStarted,
    });

    expect(experiments.map((e) => e.trackingKey).sort()).toEqual([
      "kept",
      "new",
    ]);
    expect(exposureQueryRuns).toEqual([
      skippedRun,
      {
        exposureQueryId: "eq_ran",
        identifierTypes: ["anonymous_id"],
        // A full rerun starts over from its own lookback start
        start: new Date("2024-01-11"),
        lastRunAt: runStarted,
      },
    ]);
  });
});

describe("getPastExperimentsWatermark", () => {
  const model = {
    experiments: [
      row({
        trackingKey: "a",
        exposureQueryId: "eq_1",
        latestData: new Date("2024-01-10"),
      }),
      row({
        trackingKey: "b",
        exposureQueryId: "eq_1",
        latestData: new Date("2024-01-15"),
      }),
      row({
        trackingKey: "c",
        exposureQueryId: "eq_2",
        latestData: new Date("2024-02-01"),
      }),
    ],
    exposureQueryRuns: [
      {
        exposureQueryId: "eq_1",
        identifierTypes: ["anonymous_id", "user_id"],
        start: new Date("2023-01-16"),
        lastRunAt: new Date("2024-01-16"),
      },
      {
        exposureQueryId: "eq_3",
        identifierTypes: ["user_id"],
        start: new Date("2023-01-16"),
        lastRunAt: new Date("2024-01-16"),
      },
    ],
  };

  it("continues from the latest data among the query's own rows", () => {
    expect(
      getPastExperimentsWatermark(model, "eq_1", ["user_id", "anonymous_id"]),
    ).toEqual(new Date("2024-01-15"));
  });

  it("reruns fully when the query's identifiers changed", () => {
    expect(getPastExperimentsWatermark(model, "eq_1", ["user_id"])).toBeNull();
  });

  it("reruns fully when the query found nothing", () => {
    expect(getPastExperimentsWatermark(model, "eq_3", ["user_id"])).toBeNull();
  });

  it("continues rows from before identifiers were recorded when they cover every identifier", () => {
    const legacy = {
      experiments: [
        row({
          trackingKey: "a",
          exposureQueryId: "eq_1",
          identifierType: "user_id",
          latestData: new Date("2024-01-15"),
        }),
      ],
    };
    expect(getPastExperimentsWatermark(legacy, "eq_1", ["user_id"])).toEqual(
      new Date("2024-01-15"),
    );
    // The legacy rows never counted anonymous_id
    expect(
      getPastExperimentsWatermark(legacy, "eq_1", ["user_id", "anonymous_id"]),
    ).toBeNull();
    // Unlabeled: the legacy identifier is gone, so what was counted is unknown
    expect(
      getPastExperimentsWatermark(
        { experiments: [row({ trackingKey: "a", exposureQueryId: "eq_1" })] },
        "eq_1",
        ["user_id"],
      ),
    ).toBeNull();
  });
});

describe("withCountedIdentifierTypes", () => {
  it("labels cached rows with the legacy identifier only while it's declared", () => {
    const labeled = withCountedIdentifierTypes(
      [
        row({ trackingKey: "kept", exposureQueryId: "eq_kept" }),
        row({ trackingKey: "dropped", exposureQueryId: "eq_dropped" }),
        row({
          trackingKey: "counted",
          exposureQueryId: "eq_dropped",
          identifierType: "user_id",
        }),
      ],
      [
        {
          id: "eq_kept",
          userIdType: "anonymous_id",
          userIdTypes: ["user_id", "anonymous_id"],
        },
        {
          id: "eq_dropped",
          userIdType: "anonymous_id",
          userIdTypes: ["user_id"],
        },
      ],
    );

    expect(labeled.map((e) => [e.trackingKey, e.identifierType])).toEqual([
      ["kept", "anonymous_id"],
      // Counted on anonymous_id, which the query no longer declares
      ["dropped", undefined],
      ["counted", "user_id"],
    ]);
  });
});

describe("getReadablePastExperiments", () => {
  const query = (id: string, projects?: string[]) => ({
    id,
    name: id,
    query: "",
    userIdType: "user_id",
    dimensions: [],
    projects,
  });
  const rows = [
    row({ trackingKey: "a", exposureQueryId: "eq_a" }),
    row({ trackingKey: "b", exposureQueryId: "eq_b" }),
    row({ trackingKey: "inherited", exposureQueryId: "eq_inherited" }),
    row({ trackingKey: "removed", exposureQueryId: "eq_removed" }),
  ];
  const datasource = {
    projects: ["prj_ds"],
    settings: {
      queries: {
        exposure: [
          query("eq_a", ["prj_a"]),
          query("eq_b", ["prj_b"]),
          query("eq_inherited"),
        ],
      },
    },
  };

  it("keeps rows whose query's projects, else the data source's, are readable", () => {
    const checked: string[][] = [];
    const readable = getReadablePastExperiments(rows, datasource, (p) => {
      checked.push(p);
      return p.includes("prj_a") || p.includes("prj_ds");
    });

    expect(readable.map((e) => e.trackingKey)).toEqual(["a", "inherited"]);
    expect(checked).toEqual([["prj_a"], ["prj_b"], ["prj_ds"]]);
  });

  it("drops rows from queries no longer on the data source", () => {
    expect(
      getReadablePastExperiments(rows, datasource, () => true).map(
        (e) => e.trackingKey,
      ),
    ).toEqual(["a", "b", "inherited"]);
    expect(getReadablePastExperiments(rows, {}, () => true)).toEqual([]);
  });
});

describe("rollupPastExperimentQueryStatus", () => {
  const query = (name: string, status: "succeeded" | "failed" | "running") => ({
    name,
    query: `qry_${name}`,
    status,
  });

  it("saves the successes when only some queries fail", () => {
    expect(
      rollupPastExperimentQueryStatus([
        query("a", "succeeded"),
        query("b", "failed"),
      ]),
    ).toBe("partially-succeeded");
  });

  it("fails only when every query fails", () => {
    expect(
      rollupPastExperimentQueryStatus([
        query("a", "failed"),
        query("b", "failed"),
      ]),
    ).toBe("failed");
    expect(
      rollupPastExperimentQueryStatus([
        query("a", "failed"),
        query("b", "running"),
      ]),
    ).toBe("running");
  });
});
