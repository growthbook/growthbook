import { exposureQueryFiltersByExperiment } from "../src/util/exposure-queries";

describe("exposureQueryFiltersByExperiment", () => {
  it("detects the experimentId template variable however it is spaced", () => {
    expect(
      exposureQueryFiltersByExperiment({
        query:
          "SELECT user_id, timestamp FROM exposures WHERE experiment_id = '{{experimentId}}'",
      }),
    ).toBe(true);
    expect(
      exposureQueryFiltersByExperiment({
        query: "SELECT * FROM e WHERE exp = '{{ experimentId }}'",
      }),
    ).toBe(true);
    expect(
      exposureQueryFiltersByExperiment({
        query: "SELECT * FROM e WHERE exp = {{sqlstring experimentId}}",
      }),
    ).toBe(true);
  });

  it("accepts a query that covers every experiment", () => {
    expect(
      exposureQueryFiltersByExperiment({
        query:
          "SELECT user_id, timestamp, experiment_id, variation_id FROM exposures WHERE timestamp >= '{{startDate}}'",
      }),
    ).toBe(false);
  });
});
