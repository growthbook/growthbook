import type { ProductAnalyticsExploration } from "shared/validators";
import {
  hasSubmittablePayload,
  type ExplorerDraftConfig,
} from "@/enterprise/components/ProductAnalytics/util";

export type ExplorerQueryErrorKind = "timeout" | "query";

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
  needsUpdate,
  errorKind,
  error,
  submittedExploreState,
  failedConfigMatchesDraft = null,
}: {
  loading: boolean;
  isStale: boolean;
  needsFetch: boolean;
  needsUpdate: boolean;
  errorKind: ExplorerQueryErrorKind | null;
  error: string | null;
  submittedExploreState: ExplorerDraftConfig | null;
  /** Set when the error belongs to a config other than submittedExploreState. */
  failedConfigMatchesDraft?: boolean | null;
}): ExplorerQueryPhase {
  if (loading) return { type: "loading" };
  if (!hasSubmittablePayload(submittedExploreState)) {
    return { type: isStale || needsFetch ? "stale" : "idle" };
  }

  // Cache-miss auto-submits keep errorKind and set needsFetch, so they count as stale.
  const lastAttemptApplies =
    failedConfigMatchesDraft ?? (!needsFetch && !needsUpdate);
  if (lastAttemptApplies && errorKind !== null) {
    return {
      type: "error",
      kind: errorKind,
      message: error ?? "",
    };
  }
  if (isStale || needsFetch) return { type: "stale" };
  return { type: "success" };
}
