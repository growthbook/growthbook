import type { ExplorationConfig } from "shared/validators";
import {
  getExplorationErrorKind,
  getExplorationPopulationScope,
} from "@/enterprise/components/ProductAnalytics/explorationTracking";

describe("getExplorationErrorKind", () => {
  it("groups warehouse messages without keeping their text", () => {
    expect(
      getExplorationErrorKind(
        "Query exceeded timeout of 300s on table analytics.orders",
        false,
      ),
    ).toBe("timeout");
    expect(
      getExplorationErrorKind(
        'permission denied for relation "customers"',
        false,
      ),
    ).toBe("permission");
    expect(
      getExplorationErrorKind('relation "orders_v2" does not exist', false),
    ).toBe("not_found");
    expect(
      getExplorationErrorKind('syntax error at or near "WHERE"', false),
    ).toBe("syntax");
    expect(getExplorationErrorKind("Something broke", false)).toBe("other");
  });

  it("calls a run the page gave up waiting on a client timeout", () => {
    expect(getExplorationErrorKind("Taking longer than expected", true)).toBe(
      "client_timeout",
    );
  });
});

describe("getExplorationPopulationScope", () => {
  const metricConfig = (population?: unknown) =>
    ({
      type: "metric",
      dataset: { type: "metric", values: [], population },
    }) as unknown as ExplorationConfig;

  it("tells saved, ad-hoc and unscoped explorations apart", () => {
    expect(
      getExplorationPopulationScope(
        metricConfig({ populationId: "pop_1", unit: "user_id" }),
      ),
    ).toBe("saved");
    expect(
      getExplorationPopulationScope(
        metricConfig({ steps: [{}], unit: "user_id" }),
      ),
    ).toBe("ad_hoc");
    expect(getExplorationPopulationScope(metricConfig())).toBe("none");
  });
});
