import { useUser } from "@/services/UserContext";
import useApi from "@/hooks/useApi";
import { DimensionFindingsResponse } from "@/types/dimension-findings";

// While an update is still producing breakdowns, more findings arrive without
// the snapshot itself changing, so nothing else on the page refetches this.
const ANALYZING_POLL_MS = 15000;

export default function useDimensionFindings({
  experimentId,
  snapshotId,
  enabled = true,
}: {
  experimentId: string | undefined;
  snapshotId: string | undefined;
  enabled?: boolean;
}) {
  const { hasCommercialFeature } = useUser();
  const hasFeature = hasCommercialFeature("dimension-findings");

  const { data, error, isLoading, mutate } = useApi<DimensionFindingsResponse>(
    `/experiment/${experimentId}/dimension-findings/${snapshotId}`,
    {
      shouldRun: () => enabled && hasFeature && !!experimentId && !!snapshotId,
      refreshInterval: (latest) =>
        latest?.findings?.status === "analyzing" ||
        latest?.latest?.status === "analyzing"
          ? ANALYZING_POLL_MS
          : 0,
    },
  );

  return {
    hasFeature,
    findings: data?.findings ?? null,
    latest: data?.latest ?? null,
    error,
    isLoading,
    mutate,
  };
}
