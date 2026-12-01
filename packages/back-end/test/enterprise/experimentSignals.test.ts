import {
  computeSignals,
  getExperimentSignalsNodeState,
  planQueuedExperimentSignals,
} from "back-end/src/enterprise/services/experimentSignals";

type Context = Parameters<typeof computeSignals>[0];

const getById = jest.fn();
const makeContext = (hasFeature: boolean) =>
  ({
    hasPremiumFeature: jest.fn(() => hasFeature),
    throwPlanDoesNotAllowError: (message: string) => {
      throw new Error(message);
    },
    models: { experimentSignals: { getById } },
  }) as unknown as Context;

describe("planQueuedExperimentSignals", () => {
  const update = {
    experiment: "exp_1",
    phase: 0,
    snapshotId: "snp_main",
    dependsOn: ["dim_a", "dim_b"],
  };

  it("plans a node that runs after the breakdowns, and its queued document", () => {
    const context = makeContext(true);

    const planned = planQueuedExperimentSignals(context, update);

    expect(context.hasPremiumFeature).toHaveBeenCalledWith(
      "experiment-signals",
    );
    expect(planned).toEqual({
      node: {
        id: "signals",
        dependsOn: ["dim_a", "dim_b"],
        type: "experiment-signals",
        targetId: expect.stringMatching(/^sig_/),
        previousTargetIds: [],
        maxAttempts: 2,
        startWhen: "any-succeeded",
      },
      signals: {
        id: planned?.node.targetId,
        experiment: "exp_1",
        phase: 0,
        snapshotId: "snp_main",
        status: "queued",
      },
    });
  });

  it("plans nothing without the feature", () => {
    expect(planQueuedExperimentSignals(makeContext(false), update)).toBeNull();
  });
});

describe("computeSignals", () => {
  it("is refused without the feature, before anything is read", async () => {
    await expect(computeSignals(makeContext(false), "sig_1")).rejects.toThrow(
      "Experiment signals require an Enterprise plan.",
    );
    expect(getById).not.toHaveBeenCalled();
  });
});

describe("getExperimentSignalsNodeState", () => {
  it("reads a deleted document as missing and any failure as retryable", () => {
    expect(getExperimentSignalsNodeState(undefined)).toEqual({
      status: "missing",
    });
    expect(getExperimentSignalsNodeState("queued")).toEqual({
      status: "queued",
    });
    expect(getExperimentSignalsNodeState("success")).toEqual({
      status: "success",
    });
    expect(getExperimentSignalsNodeState("error")).toEqual({
      status: "error",
      retryable: true,
    });
  });
});
