import type { NotificationRow, NotificationsResponse } from "./types";

export function isOpenAsk(n: Pick<NotificationRow, "kind" | "open">): boolean {
  return n.kind === "action" && n.open;
}

export type BellPages = {
  // The first page as last seen: the loaded pages continue from its end.
  first: NotificationsResponse | null;
  // Rows below the first page, and where the next Load more starts.
  older: { rows: NotificationRow[]; nextCursor: string | null } | null;
};

export function nextPageCursor(pages: BellPages): string | null {
  return pages.older
    ? pages.older.nextCursor
    : (pages.first?.nextCursor ?? null);
}

// The loaded pages start at page one's end, the server's cursor, and leave out
// the asks page one pins. A refresh that moves that end, or takes a row off
// page one, can leave a row in no page, so they go.
export function withFirstPage(
  pages: BellPages,
  first: NotificationsResponse,
): BellPages {
  if (pages.first === first) return pages;
  const before = pages.first;
  const listed = new Set(first.notifications.map((n) => n.id));
  const keep =
    !!before &&
    before.nextCursor === first.nextCursor &&
    before.notifications.every((n) => listed.has(n.id));
  return { first, older: keep ? pages.older : null };
}

// A Load more response applies only while the list still ends where its
// request started. Any other comes from before a refresh, or repeats a page.
export function withOlderPage(
  pages: BellPages,
  from: string,
  page: NotificationsResponse,
): BellPages {
  if (nextPageCursor(pages) !== from) return pages;
  return {
    first: pages.first,
    older: {
      rows: [...(pages.older?.rows ?? []), ...page.notifications],
      nextCursor: page.nextCursor,
    },
  };
}

// The first page's copy of a row wins.
export function bellRows(pages: BellPages): NotificationRow[] {
  const byId = new Map<string, NotificationRow>();
  for (const n of [
    ...(pages.first?.notifications ?? []),
    ...(pages.older?.rows ?? []),
  ]) {
    if (!byId.has(n.id)) byId.set(n.id, n);
  }
  return [...byId.values()];
}
