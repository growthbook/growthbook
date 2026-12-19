import { CreateDashboardBlockInterface } from "shared/enterprise";
import {
  closeLayoutGap,
  normalizeLayouts,
  reopenLayoutGap,
} from "back-end/src/enterprise/services/dashboardBlocks";

const block = (chartType: string | null, layout?: object) =>
  ({
    type: chartType ? "metric-exploration" : "markdown",
    ...(chartType ? { config: { chartType } } : {}),
    ...(layout ? { layout } : {}),
  }) as unknown as CreateDashboardBlockInterface;

const layouts = (blocks: CreateDashboardBlockInterface[]) =>
  normalizeLayouts(blocks, 24, "pack").map((b) => b.layout);

describe("normalizeLayouts auto placement", () => {
  it("stacks each block at its type's size outside drafts", () => {
    const stacked = normalizeLayouts([block("bigNumber"), block("bigNumber")]);
    expect(stacked.map((b) => b.layout)).toEqual([
      { x: 0, y: 0, w: 24, h: 8 },
      { x: 0, y: 8, w: 24, h: 8 },
    ]);
  });

  it("rows alike blocks together and stretches each row to the grid", () => {
    expect(
      layouts([
        block("bigNumber"),
        block("bigNumber"),
        block("bigNumber"),
        block("line"),
        block("bar"),
        block("line"),
        block("table"),
        block(null),
      ]),
    ).toEqual([
      // KPI tiles get a row above the grid's minimum, so a description fits without scrolling.
      { x: 0, y: 0, w: 8, h: 7 },
      { x: 8, y: 0, w: 8, h: 7 },
      { x: 16, y: 0, w: 8, h: 7 },
      { x: 0, y: 7, w: 12, h: 8 },
      { x: 12, y: 7, w: 12, h: 8 },
      { x: 0, y: 15, w: 24, h: 8 },
      { x: 0, y: 23, w: 24, h: 8 },
      { x: 0, y: 31, w: 24, h: 3 },
    ]);
  });

  it("pairs a new chart with a lone chart on the bottom row only when asked", () => {
    const blocks = [block("line", { x: 0, y: 0, w: 24, h: 8 }), block("bar")];
    expect(layouts(blocks)).toEqual([
      { x: 0, y: 0, w: 24, h: 8 },
      { x: 0, y: 8, w: 24, h: 8 },
    ]);
    expect(normalizeLayouts(blocks, 24, "join").map((b) => b.layout)).toEqual([
      { x: 0, y: 0, w: 12, h: 8 },
      { x: 12, y: 0, w: 12, h: 8 },
    ]);
  });

  it("leaves placed blocks alone", () => {
    const placed = { x: 0, y: 0, w: 10, h: 6 };
    expect(layouts([block("line", placed), block("line")])).toEqual([
      placed,
      { x: 0, y: 6, w: 24, h: 8 },
    ]);
  });
});

describe("closeLayoutGap", () => {
  const gap = (blocks: CreateDashboardBlockInterface[], gone: object) =>
    closeLayoutGap(blocks, gone as never).map((b) => b.layout);

  it("stretches the row-mates of a removed block across the row", () => {
    expect(
      gap(
        [
          block("line", { x: 0, y: 0, w: 12, h: 8 }),
          block("table", { x: 0, y: 8, w: 24, h: 8 }),
        ],
        { x: 12, y: 0, w: 12, h: 8 },
      ),
    ).toEqual([
      { x: 0, y: 0, w: 24, h: 8 },
      { x: 0, y: 8, w: 24, h: 8 },
    ]);
  });

  it("leaves a row-mate alone when a block is stacked beside it", () => {
    const chart = { x: 12, y: 0, w: 12, h: 8 };
    const tile = { x: 0, y: 4, w: 12, h: 4 };
    expect(
      gap([block("line", chart), block("bigNumber", tile)], {
        x: 0,
        y: 0,
        w: 12,
        h: 4,
      }),
    ).toEqual([chart, tile]);
  });

  it("is undone by reopenLayoutGap", () => {
    const published = [
      block("line", { x: 0, y: 0, w: 12, h: 8 }),
      block("table", { x: 0, y: 8, w: 24, h: 8 }),
    ];
    for (const gone of [
      { x: 12, y: 0, w: 12, h: 8 },
      { x: 0, y: 4, w: 24, h: 4 },
    ]) {
      // The second case removes a row that sat between the two.
      const before =
        gone.y === 4
          ? [
              block("line", { x: 0, y: 0, w: 24, h: 4 }),
              block("table", { x: 0, y: 8, w: 24, h: 8 }),
            ]
          : published;
      const closed = closeLayoutGap(before, gone as never);
      expect(closed.map((b) => b.layout)).not.toEqual(
        before.map((b) => b.layout),
      );
      expect(
        reopenLayoutGap(
          closed,
          gone as never,
          (b) => before[closed.indexOf(b)]?.layout,
        ).map((b) => b.layout),
      ).toEqual(before.map((b) => b.layout));
    }
  });

  it("reopens every block the close changed, and keeps a later resize", () => {
    const L = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
    const reopen = (before: object[], gone: object, edit?: object) => {
      const pub = before.map((l) => block("table", l));
      const closed = closeLayoutGap(pub, gone as never);
      const draft = edit
        ? [{ ...closed[0], layout: edit }, ...closed.slice(1)]
        : closed;
      return reopenLayoutGap(
        draft as CreateDashboardBlockInterface[],
        gone as never,
        (b) => pub[draft.indexOf(b)]?.layout,
      ).map((b) => b.layout);
    };
    // End tile of a row of three.
    const row = [L(0, 0, 8, 4), L(8, 0, 8, 4)];
    expect(reopen(row, L(16, 0, 8, 4))).toEqual(row);
    // A full-width row with two rows below it.
    const rows = [L(0, 8, 24, 8), L(0, 16, 24, 8)];
    expect(reopen(rows, L(0, 0, 24, 8))).toEqual(rows);
    // A block added since has no published layout: it moves clear of the rows put back.
    const added = closeLayoutGap(
      [block("table", L(0, 8, 24, 8))],
      L(0, 0, 24, 8) as never,
    );
    const withNew = [...added, block("line", L(0, 8, 24, 8))];
    expect(
      reopenLayoutGap(withNew, L(0, 0, 24, 8) as never, (b) =>
        b === withNew[0] ? L(0, 8, 24, 8) : undefined,
      ).map((b) => b.layout),
    ).toEqual([L(0, 8, 24, 8), L(0, 16, 24, 8)]);
    // A narrower grid closes and reopens with its own column count.
    const narrow = [block("line", L(0, 0, 6, 8))];
    const wide = closeLayoutGap(narrow, L(6, 0, 6, 8) as never, 12);
    expect(wide[0].layout).toEqual(L(0, 0, 12, 8));
    expect(
      reopenLayoutGap(
        wide,
        L(6, 0, 6, 8) as never,
        () => L(0, 0, 6, 8),
        12,
      ).map((b) => b.layout),
    ).toEqual([L(0, 0, 6, 8)]);
    // A block above grew into the spot since: it moves below the restored block.
    expect(reopen([L(0, 0, 24, 8)], L(0, 8, 24, 8), L(0, 0, 24, 12))).toEqual([
      L(0, 16, 24, 12),
    ]);
    // The block that moved up was resized since: it keeps its size and moves down.
    expect(reopen(rows, L(0, 0, 24, 8), L(0, 0, 24, 6))).toEqual([
      L(0, 8, 24, 6),
      L(0, 16, 24, 8),
    ]);
  });

  it("moves the rows below up when a row empties", () => {
    expect(
      gap([block("table", { x: 0, y: 8, w: 24, h: 8 })], {
        x: 0,
        y: 0,
        w: 24,
        h: 8,
      }),
    ).toEqual([{ x: 0, y: 0, w: 24, h: 8 }]);
  });
});
