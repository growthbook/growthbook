import type {
  NotificationRow,
  NotificationsResponse,
} from "@/components/Notifications/types";
import {
  bellRows,
  type BellPages,
  nextPageCursor,
  resolveOlder,
  withFirstPage,
  withOlderPage,
} from "@/components/Notifications/bellPages";

// Row n was created n minutes before the first one; the server lists newest
// first and its cursor names the last row of a page.
const row = (n: number, extra: Partial<NotificationRow> = {}) =>
  ({
    id: `ntf_${String(n).padStart(3, "0")}`,
    kind: "info",
    type: "feature.updated",
    target: { type: "feature", id: `feat_${n}` },
    open: false,
    unread: true,
    dateCreated: new Date(
      Date.UTC(2026, 10, 30, 12, 0) - n * 60_000,
    ).toISOString(),
    ...extra,
  }) as NotificationRow;
const page = (
  ns: number[],
  nextCursor: string | null,
  extra: (n: number) => Partial<NotificationRow> = () => ({}),
): NotificationsResponse => ({
  notifications: ns.map((n) => row(n, extra(n))),
  nextCursor,
});
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);
const rowIds = (ns: number[]) => ns.map((n) => row(n).id);
const ids = (pages: BellPages) => bellRows(pages).map((n) => n.id);
const openAsk = (at: number) => (n: number) =>
  n === at ? { kind: "action" as const, open: true } : {};

const empty: BellPages = { first: null, older: null };
const firstPage = page(range(1, 30), "c30");
// The first page, then one Load more.
const loaded = withOlderPage(
  withFirstPage(empty, firstPage),
  "c30",
  page(range(31, 60), "c60"),
);

describe("bell paging", () => {
  it("loads the next page from where the list ends", () => {
    expect(nextPageCursor(withFirstPage(empty, firstPage))).toBe("c30");
    expect(ids(loaded)).toEqual(rowIds(range(1, 60)));
    expect(nextPageCursor(loaded)).toBe("c60");
  });

  it("keeps the loaded rows while page one ends at the same row, and shows page one's copy of a row", () => {
    const refreshed = withFirstPage(
      loaded,
      page(range(1, 30), "c30", () => ({ unread: false })),
    );
    expect(ids(refreshed)).toEqual(rowIds(range(1, 60)));
    expect(bellRows(refreshed).filter((n) => n.unread)).toHaveLength(30);
    expect(nextPageCursor(refreshed)).toBe("c60");
  });

  it("keeps the loaded rows when the server closes an old pinned ask", () => {
    const withAsk = withOlderPage(
      withFirstPage(empty, page([90, ...range(1, 30)], "c30", openAsk(90))),
      "c30",
      page(range(31, 60), "c60"),
    );
    // The same read closed ask 90: page one still lists it, now closed.
    const refreshed = withFirstPage(
      withAsk,
      page([90, ...range(1, 30)], "c30"),
    );
    expect(ids(refreshed)).toEqual(rowIds([90, ...range(1, 60)]));
    expect(nextPageCursor(refreshed)).toBe("c60");
  });

  it("shows an open ask open until the server lists it closed", () => {
    // Past the server's pinned asks, an open ask can be in a loaded page.
    const withAsk = withOlderPage(
      withFirstPage(empty, firstPage),
      "c30",
      page(range(31, 60), "c60", openAsk(45)),
    );
    const refreshed = withFirstPage(withAsk, page(range(1, 30), "c30"));
    expect(bellRows(refreshed).find((n) => n.id === row(45).id)?.open).toBe(
      true,
    );
  });

  describe("an open ask pinned on page one, dated among the loaded rows", () => {
    // The server leaves a pinned ask out of later pages.
    const withAsk = withOlderPage(
      withFirstPage(empty, page([45, ...range(1, 30)], "c30", openAsk(45))),
      "c30",
      page(
        range(31, 60).filter((n) => n !== 45),
        "c60",
      ),
    );
    // Without the ask on page one, Load more finds it among the older rows.
    const reloads = (pages: BellPages) => {
      expect(nextPageCursor(pages)).toBe("c30");
      expect(
        ids(withOlderPage(pages, "c30", page(range(31, 60), "c60"))),
      ).toEqual(rowIds(range(1, 60)));
    };

    it("drops the loaded rows when the answered ask leaves page one", () => {
      reloads(withFirstPage(withAsk, page(range(1, 30), "c30")));
    });

    it("drops them on the next refresh when a read settles the ask first", () => {
      // The read settles the ask: page one still lists it, closed.
      const settled = withFirstPage(
        withAsk,
        page([45, ...range(1, 30)], "c30"),
      );
      expect(ids(settled)).toEqual(ids(withAsk));
      reloads(withFirstPage(settled, page(range(1, 30), "c30")));
    });
  });

  it("drops the loaded rows when page one's end moves, and skips no row after", () => {
    // A new notification: page one now ends at row 29.
    const refreshed = withFirstPage(loaded, page([0, ...range(1, 29)], "c29"));
    expect(ids(refreshed)).toEqual(rowIds(range(0, 29)));
    const next = withOlderPage(
      refreshed,
      nextPageCursor(refreshed) ?? "",
      page(range(30, 59), "c59"),
    );
    expect(ids(next)).toEqual(rowIds(range(0, 59)));
  });

  it("drops the loaded rows once page one holds the whole list", () => {
    const whole = withFirstPage(loaded, page(range(1, 12), null));
    expect(ids(whole)).toEqual(rowIds(range(1, 12)));
    expect(nextPageCursor(whole)).toBeNull();
  });

  it("ignores a Load more response from an earlier end, or a repeat", () => {
    const moved = page([0, ...range(1, 29)], "c29");
    // Out from c30, or from c60, when page one's end moved.
    const before = withFirstPage(empty, firstPage);
    const refreshed = withFirstPage(before, moved);
    expect(withOlderPage(refreshed, "c30", page(range(31, 60), "c60"))).toBe(
      refreshed,
    );
    const refreshedLoaded = withFirstPage(loaded, moved);
    expect(
      withOlderPage(refreshedLoaded, "c60", page(range(61, 90), "c90")),
    ).toBe(refreshedLoaded);
    // A second response from the same place, after the first one landed.
    expect(withOlderPage(loaded, "c30", page(range(31, 60), "c60"))).toBe(
      loaded,
    );
  });

  it("resolves loaded rows: one, about one subject, or all of them", () => {
    const keep = { drop: false };
    const unread = (pages: BellPages) =>
      (pages.older?.rows ?? []).filter((n) => n.unread).length;
    expect(unread(resolveOlder(loaded, { id: row(40).id }, keep))).toBe(29);
    expect(unread(resolveOlder(loaded, { news: row(40) }, keep))).toBe(29);
    expect(unread(resolveOlder(loaded, null, keep))).toBe(0);
  });

  it("drops resolved rows from a list of unresolved ones", () => {
    const drop = { drop: true };
    const count = (pages: BellPages) => pages.older?.rows.length ?? 0;
    expect(count(resolveOlder(loaded, { id: row(40).id }, drop))).toBe(29);
    expect(count(resolveOlder(loaded, { news: row(40) }, drop))).toBe(29);
    expect(count(resolveOlder(loaded, null, drop))).toBe(0);
  });
});
