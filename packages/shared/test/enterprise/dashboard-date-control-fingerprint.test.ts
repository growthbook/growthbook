import type { ExplorationDateRange } from "../../src/validators/product-analytics";
import { getExplorationDateControlFingerprint } from "../../src/enterprise/dashboards/utils";

function fingerprint(
  dateRange: ExplorationDateRange,
  dateGranularity: "auto" | "hour" | "day",
) {
  return getExplorationDateControlFingerprint({
    dateRange,
    dimensions: [{ dimensionType: "date", dateGranularity }],
  });
}

describe("getExplorationDateControlFingerprint", () => {
  it("treats auto as the granularity it resolves to for the range", () => {
    const range: ExplorationDateRange = { predefined: "last30Days" };
    expect(fingerprint(range, "auto")).toEqual(fingerprint(range, "day"));
  });

  it("tells auto from day when auto resolves to month", () => {
    const range: ExplorationDateRange = { predefined: "last90Days" };
    expect(fingerprint(range, "auto")).not.toEqual(fingerprint(range, "day"));
  });

  it("resolves a granularity too fine for the range the way auto does", () => {
    const range: ExplorationDateRange = { predefined: "last30Days" };
    expect(fingerprint(range, "hour")).toEqual(fingerprint(range, "auto"));
  });

  it("has no granularity without a date dimension", () => {
    expect(
      getExplorationDateControlFingerprint({
        dateRange: { predefined: "last30Days" },
        dimensions: [{ dimensionType: "dynamic" }],
      }).dateGranularity,
    ).toBeNull();
  });
});
