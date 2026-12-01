import { getExperimentSignalsNodeState } from "back-end/src/enterprise/services/experimentSignals";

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
