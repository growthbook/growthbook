import { toEntity } from "shared/validators";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";
import type { NotificationRow, WorkItem, WorkResponse } from "./types";
import { useRefreshNotifications } from "./useRefreshNotifications";

export const saysTheSame = (item: WorkItem, n: NotificationRow) =>
  item.standsFor.some((type) => type === n.type) &&
  JSON.stringify(toEntity(item.subject)) === JSON.stringify(toEntity(n.target));

export function useTodos() {
  const { apiCall } = useAuth();
  const refresh = useRefreshNotifications();
  const { data, error } = useApi<WorkResponse>("/work");
  const todos = data?.items ?? [];

  return {
    todos,
    error,
    loaded: !!data,
    // Listed until it's dismissed, so a failure shows on its row.
    dismiss: async (item: WorkItem) => {
      await apiCall("/work/dismiss", {
        method: "POST",
        body: JSON.stringify({
          source: item.source,
          subject: item.subject,
          recipient: item.recipient,
        }),
      });
      await refresh();
    },
  };
}
