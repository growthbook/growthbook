import { describe, expect, it } from "vitest";
import type { ProductAnalyticsExploration } from "shared/validators";
import type { ExplorerDraftConfig } from "@/enterprise/components/ProductAnalytics/util";
import {
  getExplorerQueryPhase,
  getQueryTimeoutErrorMessage,
  resolveExplorerQueryErrorKind,
  type ExplorerQueryFailure,
} from "@/enterprise/components/ProductAnalytics/explorerQueryPhase";

const submitted: ExplorerDraftConfig = {
  type: "fact_table",
  datasource: "ds_1",
  chartType: "bar",
  dimensions: [],
  dateRange: { predefined: "last7Days" },
  dataset: {
    type: "fact_table",
    factTableId: "ft_1",
    values: [
      {
        type: "fact_table",
        name: "value",
        rowFilters: [],
        valueType: "count",
        valueColumn: null,
        unit: null,
      },
    ],
  },
};

// Same query over a different window, so it needs its own fetch.
const edited: ExplorerDraftConfig = {
  ...submitted,
  dateRange: { predefined: "last30Days" },
};

const timeoutFailure = (config: ExplorerDraftConfig): ExplorerQueryFailure => ({
  kind: "timeout",
  message: getQueryTimeoutErrorMessage(false),
  config,
});

const settled = {
  loading: false,
  isStale: false,
  needsFetch: false,
  submittedExploreState: submitted as ExplorerDraftConfig | null,
  draftExploreState: submitted,
  lastFailure: null as ExplorerQueryFailure | null,
};

describe("getQueryTimeoutErrorMessage", () => {
  it("mentions fewer steps only for funnels", () => {
    expect(getQueryTimeoutErrorMessage(true)).toContain("or fewer steps");
    expect(getQueryTimeoutErrorMessage(false)).not.toContain("or fewer steps");
  });
});

describe("resolveExplorerQueryErrorKind", () => {
  it("records an explicit timeout even when there is no exploration", () => {
    expect(
      resolveExplorerQueryErrorKind({
        result: null,
        resultError: getQueryTimeoutErrorMessage(false),
        timeout: true,
      }),
    ).toBe("timeout");
  });

  it("treats a warehouse error exploration as a query failure", () => {
    const result = {
      status: "error",
      error: "permission denied",
    } as ProductAnalyticsExploration;
    expect(resolveExplorerQueryErrorKind({ result, resultError: null })).toBe(
      "query",
    );
  });

  it("treats a fetch error string as a query failure", () => {
    expect(
      resolveExplorerQueryErrorKind({
        result: null,
        resultError: "connection reset",
      }),
    ).toBe("query");
  });

  it("returns null on success", () => {
    const result = { status: "success" } as ProductAnalyticsExploration;
    expect(resolveExplorerQueryErrorKind({ result, resultError: null })).toBe(
      null,
    );
  });
});

describe("getExplorerQueryPhase", () => {
  it("prefers loading over a leftover error", () => {
    expect(
      getExplorerQueryPhase({
        ...settled,
        loading: true,
        lastFailure: timeoutFailure(submitted),
      }),
    ).toEqual({ type: "loading" });
  });

  it("is idle until a submittable config has been submitted", () => {
    expect(
      getExplorerQueryPhase({
        ...settled,
        submittedExploreState: null,
      }),
    ).toEqual({ type: "idle" });
  });

  it("keeps Refresh available before the first query has been submitted", () => {
    expect(
      getExplorerQueryPhase({
        ...settled,
        isStale: true,
        needsFetch: true,
        submittedExploreState: null,
      }),
    ).toEqual({ type: "stale" });
  });

  it("surfaces the last timeout while the draft matches the failed config", () => {
    expect(
      getExplorerQueryPhase({
        ...settled,
        lastFailure: timeoutFailure(submitted),
      }),
    ).toEqual({
      type: "error",
      kind: "timeout",
      message: getQueryTimeoutErrorMessage(false),
    });
  });

  it("keeps the failure after an edit that doesn't change the query", () => {
    // An axis label re-renders the same rows; the query would fail the same way.
    const relabeled: ExplorerDraftConfig = {
      ...submitted,
      chartSettings: { valueAxisLabel: "Events" },
    };
    expect(
      getExplorerQueryPhase({
        ...settled,
        submittedExploreState: relabeled,
        draftExploreState: relabeled,
        lastFailure: timeoutFailure(submitted),
      }),
    ).toMatchObject({ type: "error", kind: "timeout" });
  });

  it("surfaces a kept-previous journey failure while the draft matches the failed config", () => {
    // The earlier rows stay submitted; the failure belongs to the edit.
    const keptPrevious = {
      ...settled,
      needsFetch: true,
      lastFailure: timeoutFailure(edited),
    };
    expect(
      getExplorerQueryPhase({ ...keptPrevious, draftExploreState: edited }),
    ).toMatchObject({ type: "error", kind: "timeout" });
    expect(
      getExplorerQueryPhase({
        ...keptPrevious,
        draftExploreState: {
          ...submitted,
          dateRange: { predefined: "last90Days" },
        },
      }),
    ).toEqual({ type: "stale" });
  });

  it("surfaces a warehouse failure without matching error copy", () => {
    expect(
      getExplorerQueryPhase({
        ...settled,
        lastFailure: {
          kind: "query",
          message: "permission denied",
          config: submitted,
        },
      }),
    ).toEqual({
      type: "error",
      kind: "query",
      message: "permission denied",
    });
  });

  it("treats a required-cache miss after a failed submit as stale, not a new failure", () => {
    expect(
      getExplorerQueryPhase({
        ...settled,
        isStale: true,
        needsFetch: true,
        draftExploreState: edited,
        lastFailure: timeoutFailure(submitted),
      }),
    ).toEqual({ type: "stale" });
  });

  it("restores the failed outcome when the draft is dialed back after a cache miss", () => {
    // The cache miss left isStale set; only the draft moved back.
    expect(
      getExplorerQueryPhase({
        ...settled,
        isStale: true,
        lastFailure: timeoutFailure(submitted),
      }).type,
    ).toBe("error");
  });

  it("is stale when the draft needs a fetch and the last run succeeded", () => {
    expect(
      getExplorerQueryPhase({
        ...settled,
        isStale: true,
        needsFetch: true,
        draftExploreState: edited,
      }),
    ).toEqual({ type: "stale" });
  });

  it("is success when the last run applies and did not fail", () => {
    expect(getExplorerQueryPhase(settled)).toEqual({ type: "success" });
  });
});
