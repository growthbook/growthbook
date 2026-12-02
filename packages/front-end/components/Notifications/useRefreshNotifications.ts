import { useCallback } from "react";
import { useSWRConfig } from "swr";
import { useAuth } from "@/services/auth";

// Review actions settle or create asks and move requests between inbox lanes,
// so the bell and the inbox refresh now instead of on their next poll.
export function useRefreshNotifications(): () => Promise<void> {
  const { mutate } = useSWRConfig();
  const { orgId } = useAuth();
  return useCallback(async () => {
    const inbox = `${orgId}::/reviews/inbox`;
    await Promise.all([
      mutate(`${orgId}::/notifications/badge`),
      mutate(`${orgId}::/notifications`),
      // The inbox lists and the review page's position in them.
      mutate((key) => typeof key === "string" && key.startsWith(inbox)),
    ]);
  }, [mutate, orgId]);
}
