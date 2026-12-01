import type { NotificationRow, NotificationsResponse } from "./types";

export function isOpenAsk(n: Pick<NotificationRow, "kind" | "open">): boolean {
  return n.kind === "action" && n.open;
}

export type BellPages = {
  // The first page as last seen, to tell what a refresh took off it.
  first: NotificationsResponse | null;
  // Rows below the first page, and where the next Load more starts.
  older: { rows: NotificationRow[]; nextCursor: string | null } | null;
};

// In the server's order: newest first, then by id.
function isNewer(a: NotificationRow, b: NotificationRow): boolean {
  return (
    a.dateCreated > b.dateCreated ||
    (a.dateCreated === b.dateCreated && a.id > b.id)
  );
}
const newestFirst = (a: NotificationRow, b: NotificationRow) =>
  isNewer(a, b) ? -1 : isNewer(b, a) ? 1 : 0;

export function nextPageCursor(pages: BellPages): string | null {
  return pages.older
    ? pages.older.nextCursor
    : (pages.first?.nextCursor ?? null);
}

// Page one pins at most this many open asks (the server's BADGE_LIMIT).
const PINNED_ASKS_LIMIT = 100;

// A refreshed first page keeps the rows loaded below it, and the ones it
// pushed down, so the list neither shrinks nor skips a row. A row it lacks
// but would list by date was removed.
export function withFirstPage(
  pages: BellPages,
  first: NotificationsResponse,
): BellPages {
  if (pages.first === first) return pages;
  if (!pages.first || !pages.older) return { first, older: pages.older };
  if (first.nextCursor === null) return { first, older: null };
  // Open asks are pinned whatever their date; the rest are in date order.
  const dated = first.notifications.filter((n) => !isOpenAsk(n));
  const datedIds = new Set(dated.map((n) => n.id));
  // Sharing no dated row with the old page one, the new one can end above it,
  // and the rows between were never loaded.
  if (
    !pages.first.notifications.some((n) => !isOpenAsk(n) && datedIds.has(n.id))
  ) {
    return { first, older: null };
  }
  const edge = dated.sort(newestFirst).at(-1);
  // Below the limit, page one pins every open ask, so one it lacks was answered.
  const allAsksPinned =
    first.notifications.length - dated.length < PINNED_ASKS_LIMIT;
  const listed = new Set(first.notifications.map((n) => n.id));
  const kept = new Map<string, NotificationRow>();
  for (const n of [...pages.first.notifications, ...pages.older.rows]) {
    if (listed.has(n.id) || kept.has(n.id)) continue;
    if (edge && !isNewer(edge, n)) continue;
    kept.set(n.id, allAsksPinned && isOpenAsk(n) ? { ...n, open: false } : n);
  }
  return {
    first,
    older: {
      rows: [...kept.values()].sort(newestFirst),
      nextCursor: pages.older.nextCursor,
    },
  };
}

// A Load more response applies only while the list still ends where its
// request started. Any other comes from before a refresh, or repeats a page.
export function withOlderPage(
  pages: BellPages,
  from: string,
  page: NotificationsResponse,
): BellPages {
  if (nextPageCursor(pages) !== from) return pages;
  const rows = new Map((pages.older?.rows ?? []).map((n) => [n.id, n]));
  for (const n of page.notifications) if (!rows.has(n.id)) rows.set(n.id, n);
  return {
    first: pages.first,
    older: {
      rows: [...rows.values()].sort(newestFirst),
      nextCursor: page.nextCursor,
    },
  };
}

// The first page's copy of a row wins.
export function bellRows(pages: BellPages): NotificationRow[] {
  const first = pages.first?.notifications ?? [];
  const listed = new Set(first.map((n) => n.id));
  return [
    ...first,
    ...(pages.older?.rows ?? []).filter((n) => !listed.has(n.id)),
  ];
}
