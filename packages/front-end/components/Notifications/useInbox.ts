import type { InboxView } from "./listFilters";
import { useNotificationList } from "./useNotificationList";
import { saysTheSame, useTodos } from "./useTodos";

// What I owe, and the updates I haven't resolved. The inbox, like the badge,
// has only what my settings put in it.
export function useInbox(view: InboxView = "inbox") {
  const inboxOnly = view === "inbox";
  const { todos, error, loaded, dismiss } = useTodos();
  const updates = useNotificationList({
    query: `state=${inboxOnly ? "inbox" : "unresolved"}`,
  });

  return {
    todos: todos
      .filter((item) => item.inInbox || !inboxOnly)
      .map((item) => ({
        ...item,
        detail: updates.rows.find((n) => saysTheSame(item, n))?.detail ?? null,
      })),
    updates: {
      ...updates,
      rows: updates.rows.filter((n) => !todos.some((w) => saysTheSame(w, n))),
      resolveAll: () => updates.resolveAll({ inboxOnly }),
    },
    error: error ?? updates.error,
    loaded: loaded && updates.loaded,
    dismiss,
  };
}
