import { useCallback } from "react";
import { useUser } from "@/services/UserContext";
import { isNotFoundError } from "@/services/apiCallError";

// A missing stored result was removed by retention only where the org has it
// on. Anywhere else a 404 is a real error (no access, or a bad id).
export function useIsExpiredResultError(): (e: unknown) => boolean {
  const { settings } = useUser();
  const retentionOn = !!settings?.productAnalyticsResultRetentionEnabled;
  return useCallback(
    (e: unknown) => retentionOn && isNotFoundError(e),
    [retentionOn],
  );
}
