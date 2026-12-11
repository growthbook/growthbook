import { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { Queries } from "shared/types/query";
import {
  getPrecomputedDimensions,
  getPrecomputedUnitDimensionIds,
  getSnapshotQueryStatus,
  getSnapshotSummaryPath,
  isAwaitingQueries,
} from "@/components/Experiment/SnapshotProvider";
import { getQueryStatus } from "@/components/Queries/RunQueriesButton";

describe("SnapshotProvider helpers", () => {
  it("keeps precomputed unit dimension ids separate from experiment dimensions", () => {
    const experiment = {
      precomputedUnitDimensionIds: ["dim_lsmi63z9mostosl7"],
    } as ExperimentInterfaceStringDates;
    const snapshot = {
      type: "standard",
      dimension: null,
      settings: {
        dimensions: [{ id: "precomputed:country" }],
        precomputedUnitDimensionIds: ["dim_lsmi63z9mostosl7"],
      },
    } as ExperimentSnapshotInterface;

    expect(getPrecomputedDimensions(snapshot, undefined)).toEqual([
      "precomputed:country",
    ]);
    expect(
      getPrecomputedUnitDimensionIds(experiment, snapshot, undefined),
    ).toEqual(["dim_lsmi63z9mostosl7"]);
  });

  it("shows the Data Source's pre-computed dimensions unless the experiment overrides them", () => {
    const snapshot = {
      type: "standard",
      dimension: null,
      settings: { dimensions: [], precomputedUnitDimensionIds: ["dim_ds"] },
    } as unknown as ExperimentSnapshotInterface;
    const experiment = (
      precomputedUnitDimensionIds: string[],
      overridePrecomputedUnitDimensions?: boolean,
    ) =>
      ({
        precomputedUnitDimensionIds,
        overridePrecomputedUnitDimensions,
      }) as ExperimentInterfaceStringDates;

    expect(
      getPrecomputedUnitDimensionIds(experiment([]), snapshot, undefined),
    ).toEqual(["dim_ds"]);
    expect(
      getPrecomputedUnitDimensionIds(
        experiment(["dim_x"], false),
        snapshot,
        undefined,
      ),
    ).toEqual(["dim_ds"]);
    expect(
      getPrecomputedUnitDimensionIds(
        experiment(["dim_x"], true),
        snapshot,
        undefined,
      ),
    ).toEqual([]);
  });

  it("builds snapshot-summary paths for default, dimension, and typed views", () => {
    expect(
      getSnapshotSummaryPath({
        experimentId: "exp_1",
        phase: 0,
        dimension: "",
      }),
    ).toBe("/experiment/exp_1/snapshot-summary/0");
    expect(
      getSnapshotSummaryPath({
        experimentId: "exp_1",
        phase: 0,
        dimension: "country",
      }),
    ).toBe("/experiment/exp_1/snapshot-summary/0?dimension=country");
    expect(
      getSnapshotSummaryPath({
        experimentId: "exp_1",
        phase: 0,
        dimension: "",
        snapshotType: "exploratory",
      }),
    ).toBe("/experiment/exp_1/snapshot-summary/0?type=exploratory");
  });

  it("reads snapshots without queries yet as queued or running", () => {
    const finished: Queries = [
      { name: "a", query: "q", status: "succeeded" },
      { name: "b", query: "q", status: "succeeded" },
      { name: "c", query: "q", status: "failed" },
    ];

    expect(isAwaitingQueries({ status: "queued", queries: [] })).toBe(true);
    expect(getSnapshotQueryStatus({ status: "queued", queries: [] })).toEqual({
      status: "queued",
    });

    expect(isAwaitingQueries({ status: "running", queries: [] })).toBe(true);
    expect(getSnapshotQueryStatus({ status: "running", queries: [] })).toEqual({
      status: "running",
    });

    const running = {
      status: "running" as const,
      queries: [{ name: "a", query: "q", status: "running" as const }],
    };
    expect(isAwaitingQueries(running)).toBe(false);
    expect(getSnapshotQueryStatus(running).status).toBe("running");

    const success = { status: "success" as const, queries: finished };
    expect(isAwaitingQueries(success)).toBe(false);
    expect(getSnapshotQueryStatus(success)).toEqual(getQueryStatus(finished));
    expect(getSnapshotQueryStatus(success).status).toBe("partially-succeeded");

    const error = { status: "error" as const, queries: [], error: "boom" };
    expect(isAwaitingQueries(error)).toBe(false);
    expect(getSnapshotQueryStatus(error)).toEqual(getQueryStatus([], "boom"));
    expect(getSnapshotQueryStatus(error).status).toBe("failed");

    for (const latest of [undefined, null]) {
      expect(isAwaitingQueries(latest)).toBe(false);
      expect(getSnapshotQueryStatus(latest).status).toBe("succeeded");
    }
  });
});
