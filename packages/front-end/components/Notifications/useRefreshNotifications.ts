import { useCallback } from "react";
import { useSWRConfig } from "swr";
import { useAuth } from "@/services/auth";

export function useRefreshNotifications(): () => Promise<void> {
  const { mutate } = useSWRConfig();
  const { orgId } = useAuth();
  return useCallback(async () => {
    // The list's keys carry its view and cursor.
    await mutate(
      (key) =>
        typeof key === "string" &&
        (key.startsWith(`${orgId}::/notifications`) ||
          key === `${orgId}::/work`),
    );
  }, [mutate, orgId]);
}
