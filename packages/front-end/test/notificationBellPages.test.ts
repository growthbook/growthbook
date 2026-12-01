import type {
  NotificationRow,
  NotificationsResponse,
} from "@/components/Notifications/types";
import {
  bellRows,
  type BellPages,
  nextPageCursor,
  withFirstPage,
  withOlderPage,
} from "@/components/Notifications/bellPages";

// Row n was created n minutes before the first one; the server lists newest
// first and its cursor names the last row of a page.
const row = (n: number, extra: Partial<NotificationRow> = {}) =>
  ({
    id: `ntf_${String(n).padStart(3, "0")}`,
    kind: "info",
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
const ids = (pages: BellPages) => bellRows(pages).map((n) => n.id);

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
    expect(ids(loaded)).toHaveLength(60);
    expect(nextPageCursor(loaded)).toBe("c60");
  });

  it("keeps the loaded rows when a new notification moves the first page's end, with no gap", () => {
    const refreshed = withFirstPage(loaded, page([0, ...range(1, 29)], "c29"));
    expect(ids(refreshed)).toEqual(range(0, 60).map((n) => row(n).id));
    expect(nextPageCursor(refreshed)).toBe("c60");
  });

  it("drops a row the refreshed first page no longer lists, and takes its copy of a row it also loaded", () => {
    // Row 1 was removed, so the first page now reaches row 31.
    const refreshed = withFirstPage(
      loaded,
      page(range(2, 31), "c31", () => ({ unread: false })),
    );
    expect(ids(refreshed)).toEqual(range(2, 60).map((n) => row(n).id));
    expect(bellRows(refreshed).find((n) => n.id === row(31).id)?.unread).toBe(
      false,
    );
    expect(nextPageCursor(refreshed)).toBe("c60");
  });

  it("closes an open ask the refreshed first page no longer pins", () => {
    const pinned = page([90, ...range(1, 30)], "c30", (n) =>
      n === 90 ? { kind: "action", open: true } : {},
    );
    const withAsk = withOlderPage(
      withFirstPage(empty, pinned),
      "c30",
      page(range(31, 60), "c60"),
    );
    const answered = withFirstPage(withAsk, page(range(1, 30), "c30"));
    const ask = bellRows(answered).find((n) => n.id === row(90).id);
    expect(ask?.open).toBe(false);
  });

  it("keeps an open ask open while page one pins as many asks as the server lists", () => {
    // The server pins its 100 newest open asks. Asks 200-299 are open; a new
    // ask (0) pushes ask 299 off the pinned list, but 299 stays open.
    const ask = (n: number) =>
      n === 0 || n >= 200 ? { kind: "action" as const, open: true } : {};
    const withAsks = withOlderPage(
      withFirstPage(
        empty,
        page([...range(200, 299), ...range(1, 30)], "c30", ask),
      ),
      "c30",
      page(range(31, 60), "c60"),
    );
    const refreshed = withFirstPage(
      withAsks,
      page([0, ...range(200, 298), ...range(1, 29)], "c29", ask),
    );
    expect(bellRows(refreshed).find((n) => n.id === row(299).id)?.open).toBe(
      true,
    );
  });

  it("drops the loaded rows when more new rows arrive than page one holds", () => {
    // 35 new rows: page one now ends above the old page one, and the rows
    // between were never loaded.
    const refreshed = withFirstPage(loaded, page(range(-35, -6), "c-6"));
    expect(ids(refreshed)).toEqual(range(-35, -6).map((n) => row(n).id));
    expect(nextPageCursor(refreshed)).toBe("c-6");
  });

  it("drops the loaded rows once the first page holds the whole list", () => {
    const whole = withFirstPage(loaded, page(range(1, 12), null));
    expect(ids(whole)).toHaveLength(12);
    expect(nextPageCursor(whole)).toBeNull();
  });

  it("skips no row when a new notification moves the first page while a Load more is out", () => {
    const newRow = page([0, ...range(1, 29)], "c29");

    // Nothing loaded yet: the late page from c30 is ignored, and the next
    // Load more starts at c29, so row 30 comes back.
    const before = withFirstPage(empty, firstPage);
    const from = nextPageCursor(before) ?? "";
    const refreshed = withFirstPage(before, newRow);
    const late = withOlderPage(refreshed, from, page(range(31, 60), "c60"));
    expect(late).toBe(refreshed);
    const again = withOlderPage(
      late,
      nextPageCursor(late) ?? "",
      page(range(30, 59), "c59"),
    );
    expect(ids(again)).toEqual(range(0, 59).map((n) => row(n).id));

    // A page already loaded: row 30 moves into the loaded rows, and the
    // response from c60 still continues the list.
    const fromLoaded = nextPageCursor(loaded) ?? "";
    const landed = withOlderPage(
      withFirstPage(loaded, newRow),
      fromLoaded,
      page(range(61, 90), "c90"),
    );
    expect(ids(landed)).toEqual(range(0, 90).map((n) => row(n).id));
    expect(nextPageCursor(landed)).toBe("c90");
  });

  it("ignores a Load more response from where the list no longer ends", () => {
    const first = withFirstPage(empty, firstPage);
    // The first page refreshed while a request from c30 was out.
    const moved = withFirstPage(first, page([0, ...range(1, 29)], "c29"));
    expect(withOlderPage(moved, "c30", page(range(31, 60), "c60"))).toBe(moved);
    // A second response from the same place, after the first one landed.
    expect(withOlderPage(loaded, "c30", page(range(31, 60), "c60"))).toBe(
      loaded,
    );
  });
});
