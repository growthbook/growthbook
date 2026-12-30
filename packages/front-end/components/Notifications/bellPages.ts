import type { NotificationRow, NotificationsResponse } from "./types";

export type BellPages = {
  first: NotificationsResponse | null;
  older: { rows: NotificationRow[]; nextCursor: string | null } | null;
};

export function nextPageCursor(pages: BellPages): string | null {
  return pages.older
    ? pages.older.nextCursor
    : (pages.first?.nextCursor ?? null);
}

// A refresh that moves page one's end, or takes a row off it, can leave a row in no page.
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

// A response from before a refresh no longer continues the list.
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

const newsKey = (n: Pick<NotificationRow, "type" | "target">) =>
  `${n.type}|${JSON.stringify(n.target)}`;

// One kind of news per subject, as the server collapses them within a page.
export function bellRows(
  pages: BellPages,
  { repeats = false }: { repeats?: boolean } = {},
): NotificationRow[] {
  const seen = new Set<string>();
  return [
    ...(pages.first?.notifications ?? []),
    ...(pages.older?.rows ?? []),
  ].filter((n) => {
    const keys = repeats ? [n.id] : [n.id, newsKey(n)];
    if (keys.some((k) => seen.has(k))) return false;
    keys.forEach((k) => seen.add(k));
    return true;
  });
}

// A refresh reads only the first page, so rows below it are settled here.
export function resolveOlder(
  pages: BellPages,
  resolved:
    | { id: string }
    | { news: Pick<NotificationRow, "type" | "target"> }
    | null,
  { drop }: { drop: boolean },
): BellPages {
  if (!pages.older) return pages;
  const key = resolved && "news" in resolved ? newsKey(resolved.news) : null;
  const matches = (n: NotificationRow) =>
    resolved === null ||
    ("id" in resolved ? n.id === resolved.id : newsKey(n) === key);
  const { rows } = pages.older;
  return {
    ...pages,
    older: {
      ...pages.older,
      rows: drop
        ? rows.filter((n) => !matches(n))
        : rows.map((n) => (matches(n) ? { ...n, unread: false } : n)),
    },
  };
}
