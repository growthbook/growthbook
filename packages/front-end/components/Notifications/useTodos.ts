import { toEntity } from "shared/validators";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";
import type { NotificationRow, WorkItem, WorkResponse } from "./types";
import { useRefreshNotifications } from "./useRefreshNotifications";

export const saysTheSame = (item: WorkItem, n: NotificationRow) =>
  item.standsFor.some((type) => type === n.type) &&
  JSON.stringify(toEntity(item.subject)) === JSON.stringify(toEntity(n.target));

// What I owe, until it's done or dismissed.
export function useTodos() {
  const { apiCall } = useAuth();
  const refresh = useRefreshNotifications();
  const { data, error, mutate } = useApi<WorkResponse>("/work");
  const todos = data?.items ?? [];

  return {
    todos,
    error,
    loaded: !!data,
    dismiss: async (item: WorkItem) => {
      await mutate(
        { items: todos.filter((w) => w.key !== item.key) },
        { revalidate: false },
      );
      await apiCall("/work/dismiss", {
        method: "POST",
        body: JSON.stringify({ source: item.source, subject: item.subject }),
      }).finally(refresh);
    },
  };
}
