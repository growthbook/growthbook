import useApi from "@/hooks/useApi";
import type { BadgeResponse } from "./types";

export function useNotificationBadge({
  enabled = true,
  refreshInterval,
}: { enabled?: boolean; refreshInterval?: number } = {}) {
  const { data, mutate } = useApi<BadgeResponse>("/notifications/badge", {
    shouldRun: () => enabled,
    refreshInterval,
  });
  const count = data?.count ?? 0;
  return { count, label: data?.capped ? `${count}+` : `${count}`, mutate };
}
