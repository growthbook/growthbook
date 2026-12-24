import { useState } from "react";
import type { NotificationEntity, NotificationType } from "shared/validators";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";
import type { UpdatesShown } from "./notificationParts";
import type {
  NotificationRow,
  NotificationsResponse,
  WorkItem,
  WorkResponse,
} from "./types";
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

// My notifications for one query, page by page, and my to-dos. `query` is the
// list's query string, or null when nothing can match it. `repeats` as the
// query asks the server for them.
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
  // Pages after the first, loaded on request, kept while the first one's end
  // stays.
  const [held, setHeld] = useState({ query, repeats, pages: NO_PAGES });
  if (data && (held.query !== query || held.pages.first !== data)) {
    setHeld({
      query,
      repeats,
      pages: withFirstPage(held.query === query ? held.pages : NO_PAGES, data),
    });
  }
  // A new query shows the last one's rows until its own arrive.
  const pages = query === null ? NO_PAGES : held.pages;
  const setPages = (fn: (p: BellPages) => BellPages) =>
    setHeld((h) => (h.query === query ? { ...h, pages: fn(h.pages) } : h));

  const nextCursor = nextPageCursor(pages);
  const loadMore = async () => {
    if (!nextCursor) return;
    const page = await apiCall<NotificationsResponse>(
      `/notifications?${query}&cursor=${encodeURIComponent(nextCursor)}`,
    );
    setPages((p) => withOlderPage(p, nextCursor, page));
  };

  // What I owe, until it's done or dismissed.
  const { data: workData, mutate: mutateWork } = useApi<WorkResponse>("/work");
  const work = workData?.items ?? [];

  return {
    rows: bellRows(pages, { repeats: held.repeats }),
    work,
    error: query === null ? undefined : error,
    loaded: query === null || !!pages.first,
    // Showing the last query's rows while this one's load.
    stale: query !== null && !data && !!pages.first,
    nextCursor,
    loadMore,
    refresh,
    dismiss: async (item: WorkItem) => {
      await mutateWork(
        { items: work.filter((w) => w.key !== item.key) },
        { revalidate: false },
      );
      await apiCall("/work/dismiss", {
        method: "POST",
        body: JSON.stringify({ source: item.source, subject: item.subject }),
      }).finally(refresh);
    },
    dismissAll: async () => {
      await apiCall("/work/dismiss-all", { method: "POST" });
      await refresh();
    },
    markRead: async (n: NotificationRow) => {
      if (!n.unread) return;
      await apiCall(`/notifications/${n.id}/read`, { method: "POST" });
      await refresh();
    },
    // Every notification of this kind about the same draft, as they count as
    // one.
    resolve: async (n: { target: NotificationEntity; type: string }) => {
      await apiCall("/notifications/resolve", {
        method: "POST",
        body: JSON.stringify({
          entity: n.target,
          type: n.type as NotificationType,
        }),
      });
      setPages((p) => resolveOlder(p, n));
      await refresh();
    },
    resolveAll: async (shown: UpdatesShown) => {
      await apiCall("/notifications/read-all", {
        method: "POST",
        body: JSON.stringify({ important: shown === "important" }),
      });
      setPages((p) => resolveOlder(p));
      await refresh();
    },
  };
}
