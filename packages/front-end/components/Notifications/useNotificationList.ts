import { useState } from "react";
import type { NotificationEntity, NotificationType } from "shared/validators";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";
import type { NotificationRow, NotificationsResponse } from "./types";
import {
  bellRows,
  type BellPages,
  nextPageCursor,
  resolveOlder,
  withFirstPage,
  withOlderPage,
} from "./bellPages";
import { useRefreshNotifications } from "./useRefreshNotifications";

const NO_PAGES: BellPages = { first: null, older: null };

// A null `query` can match nothing.
export function useNotificationList({
  query,
  repeats = false,
}: {
  query: string | null;
  repeats?: boolean;
}) {
  const { apiCall } = useAuth();
  const refresh = useRefreshNotifications();

  const { data, error } = useApi<NotificationsResponse>(
    `/notifications?${query}`,
    { shouldRun: () => query !== null },
  );
  const [held, setHeld] = useState({ query, repeats, pages: NO_PAGES });
  if (data && (held.query !== query || held.pages.first !== data)) {
    setHeld({
      query,
      repeats,
      pages: withFirstPage(held.query === query ? held.pages : NO_PAGES, data),
    });
  }
  const pages = query === null ? NO_PAGES : held.pages;
  const setPages = (fn: (p: BellPages) => BellPages) =>
    setHeld((h) => (h.query === query ? { ...h, pages: fn(h.pages) } : h));

  // As the server reads it: no state lists the unresolved.
  const state = new URLSearchParams(query ?? "").get("state");
  const settle = { drop: state !== "all" && state !== "resolved" };

  const nextCursor = nextPageCursor(pages);
  const loadMore = async () => {
    if (!nextCursor) return;
    const page = await apiCall<NotificationsResponse>(
      `/notifications?${query}&cursor=${encodeURIComponent(nextCursor)}`,
    );
    setPages((p) => withOlderPage(p, nextCursor, page));
  };

  return {
    rows: bellRows(pages, { repeats: held.repeats }),
    error: query === null ? undefined : error,
    loaded: query === null || !!pages.first,
    stale: query !== null && !data && !!pages.first,
    nextCursor,
    loadMore,
    markRead: async (n: NotificationRow) => {
      if (!n.unread) return;
      await apiCall(`/notifications/${n.id}/read`, { method: "POST" });
      setPages((p) => resolveOlder(p, { id: n.id }, settle));
      await refresh();
    },
    // All of this kind about the same draft, as they count as one.
    resolve: async (n: { target: NotificationEntity; type: string }) => {
      await apiCall("/notifications/resolve", {
        method: "POST",
        body: JSON.stringify({
          entity: n.target,
          type: n.type as NotificationType,
        }),
      });
      setPages((p) => resolveOlder(p, { news: n }, settle));
      await refresh();
    },
    resolveAll: async ({ inboxOnly }: { inboxOnly: boolean }) => {
      await apiCall("/notifications/read-all", {
        method: "POST",
        body: JSON.stringify({ inboxOnly }),
      });
      setPages((p) => resolveOlder(p, null, settle));
      await refresh();
    },
  };
}
