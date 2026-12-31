import { toEntity } from "shared/validators";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";
import type { NotificationRow, WorkItem, WorkResponse } from "./types";
import { useRefreshNotifications } from "./useRefreshNotifications";

// A closed row from before the to-do's latest news is old, such as an earlier verdict's.
export const saysTheSame = (item: WorkItem, n: NotificationRow) =>
  (n.open || n.dateCreated >= item.since) &&
  item.standsFor.some((type) => type === n.type) &&
  JSON.stringify(toEntity(item.subject)) === JSON.stringify(toEntity(n.target));

function useSetAside() {
  const { apiCall } = useAuth();
  const refresh = useRefreshNotifications();
  return async (
    action: "dismiss" | "restore",
    { source, subject, recipient }: WorkItem,
  ) => {
    await apiCall(`/work/${action}`, {
      method: "POST",
      body: JSON.stringify({ source, subject, recipient }),
    });
    await refresh();
  };
}

export function useTodos() {
  const setAside = useSetAside();
  const { data, error } = useApi<WorkResponse>("/work");
  const todos = data?.items ?? [];

  return {
    todos,
    error,
    loaded: !!data,
    // Listed until it's dismissed, so a failure shows on its row.
    dismiss: (item: WorkItem) => setAside("dismiss", item),
  };
}

export function useDismissedTodos() {
  const setAside = useSetAside();
  const { data, error } = useApi<WorkResponse>("/work/dismissed");
  return {
    error,
    dismissed: data?.items ?? [],
    restore: (item: WorkItem) => setAside("restore", item),
  };
}
