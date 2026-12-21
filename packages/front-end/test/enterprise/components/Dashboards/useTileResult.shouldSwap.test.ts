import type { ProductAnalyticsExploration } from "shared/validators";
import type { ExplorationPoll } from "@/enterprise/components/ProductAnalytics/useExplorationRunner";
import {
  shouldSwap,
  TileResult,
} from "@/enterprise/components/Dashboards/DashboardEditor/DashboardBlock/useTileResult";

const exploration = (
  id: string,
  day: number,
  status: ProductAnalyticsExploration["status"] = "success",
): ProductAnalyticsExploration => ({
  id,
  organization: "org",
  dateCreated: new Date(2026, 11, day),
  dateUpdated: new Date(2026, 11, day),
  datasource: "ds",
  configHash: "hash",
  valueHashes: [],
  config: {
    type: "sql",
    datasource: "ds",
    dimensions: [],
    chartType: "line",
    dateRange: { predefined: "last7Days" },
    dataset: {
      type: "sql",
      sql: "SELECT 1",
      timestampColumn: null,
      columnTypes: {},
      values: [],
    },
  },
  result: { rows: [] },
  dateStart: "2026-12-01",
  dateEnd: "2026-12-08",
  runStarted: null,
  status,
  error: null,
  queries: [],
});

const poll = (data: ProductAnalyticsExploration | null): ExplorationPoll => ({
  data,
  query: null,
  error: null,
});

const failedPoll: ExplorationPoll = { data: null, query: null, error: "boom" };

const kept = (
  primary: ProductAnalyticsExploration,
  comparison: TileResult["comparison"] = null,
): TileResult => ({
  exploration: primary,
  query: null,
  comparison,
  update: null,
});

const ready = (e: ProductAnalyticsExploration): TileResult["comparison"] => ({
  status: "ready",
  exploration: e,
});

describe("shouldSwap", () => {
  it("swaps in a newer primary", () => {
    expect(
      shouldSwap(kept(exploration("a", 1)), {
        primary: poll(exploration("b", 2)),
        comparison: null,
        expired: false,
      }),
    ).toBe(true);
  });

  it("swaps in a newer successful comparison for the same primary", () => {
    expect(
      shouldSwap(kept(exploration("a", 1), ready(exploration("c1", 1))), {
        primary: poll(exploration("a", 1)),
        comparison: poll(exploration("c2", 2)),
        expired: false,
      }),
    ).toBe(true);
  });

  it("keeps the shown result over an older primary", () => {
    expect(
      shouldSwap(kept(exploration("b", 2)), {
        primary: poll(exploration("a", 1)),
        comparison: null,
        expired: false,
      }),
    ).toBe(false);
  });

  it("keeps the shown result when the primary and comparison are unchanged", () => {
    expect(
      shouldSwap(kept(exploration("a", 1), ready(exploration("c1", 1))), {
        primary: poll(exploration("a", 1)),
        comparison: poll(exploration("c1", 1)),
        expired: false,
      }),
    ).toBe(false);
  });

  it("never replaces a ready comparison with a failed or missing one", () => {
    const shown = kept(exploration("a", 1), ready(exploration("c1", 1)));
    expect(
      shouldSwap(shown, {
        primary: poll(exploration("b", 2)),
        comparison: failedPoll,
        expired: false,
      }),
    ).toBe(false);
    expect(
      shouldSwap(shown, {
        primary: poll(exploration("b", 2)),
        comparison: poll(null),
        expired: false,
      }),
    ).toBe(false);
  });

  it("never swaps while the comparison is running", () => {
    expect(
      shouldSwap(kept(exploration("a", 1)), {
        primary: poll(exploration("b", 2)),
        comparison: poll(exploration("c2", 2, "running")),
        expired: false,
      }),
    ).toBe(false);
  });

  it("swaps in a newer primary when the shown comparison isn't ready", () => {
    expect(
      shouldSwap(kept(exploration("a", 1), { status: "failed", error: "x" }), {
        primary: poll(exploration("b", 2)),
        comparison: failedPoll,
        expired: false,
      }),
    ).toBe(true);
  });
});
