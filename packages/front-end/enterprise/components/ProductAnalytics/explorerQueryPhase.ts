import type { ProductAnalyticsExploration } from "shared/validators";
import {
  compareDraftWithConfig,
  hasSubmittablePayload,
  type ExplorerDraftConfig,
} from "@/enterprise/components/ProductAnalytics/util";

export type ExplorerQueryErrorKind = "timeout" | "query";

/** The last completed run's failure, with the config that was submitted. */
export type ExplorerQueryFailure = {
  kind: ExplorerQueryErrorKind;
  message: string;
  config: ExplorerDraftConfig;
};

export type ExplorerQueryPhase =
  | { type: "idle" }
  | { type: "loading" }
  | { type: "stale" }
  | { type: "success" }
  | { type: "error"; kind: ExplorerQueryErrorKind; message: string };

export function getQueryTimeoutErrorMessage(isFunnel: boolean): string {
  return isFunnel
    ? "This query is taking longer than expected. Try a shorter date range or fewer steps, then run again."
    : "This query is taking longer than expected. Try a shorter date range, then run again.";
}

export function resolveExplorerQueryErrorKind({
  result,
  resultError,
  timeout = false,
}: {
  result: ProductAnalyticsExploration | null;
  resultError: string | null;
  timeout?: boolean;
}): ExplorerQueryErrorKind | null {
  if (timeout) return "timeout";
  if (
    resultError !== null ||
    result?.status === "error" ||
    Boolean(result?.error)
  ) {
    return "query";
  }
  return null;
}

export function getExplorerQueryPhase({
  loading,
  isStale,
  needsFetch,
  submittedExploreState,
  draftExploreState,
  lastFailure,
}: {
  loading: boolean;
  isStale: boolean;
  needsFetch: boolean;
  submittedExploreState: ExplorerDraftConfig | null;
  draftExploreState: ExplorerDraftConfig;
  lastFailure: ExplorerQueryFailure | null;
}): ExplorerQueryPhase {
  if (loading) return { type: "loading" };
  if (!hasSubmittablePayload(submittedExploreState)) {
    return { type: isStale || needsFetch ? "stale" : "idle" };
  }

  // A required-cache miss keeps lastFailure, so the error returns once the
  // draft is back on the failed query. Render-only edits would fail the same way.
  if (
    lastFailure &&
    !compareDraftWithConfig(lastFailure.config, draftExploreState).needsFetch
  ) {
    return {
      type: "error",
      kind: lastFailure.kind,
      message: lastFailure.message,
    };
  }
  if (isStale || needsFetch) return { type: "stale" };
  return { type: "success" };
}
