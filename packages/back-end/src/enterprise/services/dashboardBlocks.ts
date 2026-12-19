import { v4 as uuidv4 } from "uuid";
import uniqid from "uniqid";
import isEqual from "lodash/isEqual";
import {
  ApiCreateDashboardBlockInterface,
  ApiDashboardBlockInterface,
  BlockLayout,
  CreateDashboardBlockInterface,
  DASHBOARD_GRID_COLS,
  DashboardBlockInterface,
  DashboardBlockWithAnalysisId,
  getBlockSizeBoundsForBlock,
} from "shared/enterprise";
import { getValidDate } from "shared/dates";
import { isBigNumberTiles } from "shared/validators";
import {
  removeMongooseFields,
  ToInterface,
} from "back-end/src/util/mongo.util";

// Block conversions shared by the dashboard model and the draft service, kept apart so neither imports the other for them.

export const blockToInterface: ToInterface<DashboardBlockInterface> = (doc) => {
  return removeMongooseFields<DashboardBlockInterface>(doc);
};

export function generateDashboardBlockIds(
  organization: string,
  initialValue: CreateDashboardBlockInterface,
): DashboardBlockInterface {
  const block = {
    ...initialValue,
    organization,
    id: uniqid("dshblk_"),
    uid: uuidv4().replace(/-/g, ""),
  };

  return blockToInterface(block);
}

export function toBlockApiInterface(
  block: DashboardBlockInterface,
): ApiDashboardBlockInterface {
  switch (block.type) {
    case "metric-explorer":
      return {
        ...block,
        analysisSettings: {
          ...block.analysisSettings,
          startDate: getValidDate(
            block.analysisSettings.startDate,
          ).toISOString(),
          endDate: getValidDate(block.analysisSettings.endDate).toISOString(),
        },
      };
    case "experiment-metric":
    case "experiment-dimension":
    case "experiment-time-series":
    case "sql-explorer":
    case "markdown":
    case "experiment-metadata":
    case "metric-experiments":
    case "experiments-scaled-impact":
    case "experiments-win-rate":
    case "experiments-status":
    case "experiment-traffic":
    case "metric-exploration":
    case "fact-table-exploration":
    case "data-source-exploration":
    case "sql-exploration":
    case "funnel-exploration":
    default:
      return block;
  }
}

export function fromBlockApiInterface(
  apiBlock:
    | ApiDashboardBlockInterface
    // Only reached once its chart has been run; see `runNewApiExplorationBlocks`.
    | DashboardBlockWithAnalysisId<ApiCreateDashboardBlockInterface>,
): DashboardBlockInterface | CreateDashboardBlockInterface {
  switch (apiBlock.type) {
    case "metric-explorer":
      return {
        ...apiBlock,
        analysisSettings: {
          ...apiBlock.analysisSettings,
          startDate: getValidDate(apiBlock.analysisSettings.startDate),
          endDate: getValidDate(apiBlock.analysisSettings.endDate),
        },
      };
    case "sql-explorer":
      return {
        ...apiBlock,
        blockConfig: apiBlock.blockConfig ?? [],
      };
    case "experiment-metric":
    case "experiment-dimension":
    case "experiment-time-series":
    case "markdown":
    case "experiment-metadata":
    case "metric-experiments":
    case "experiments-scaled-impact":
    case "experiments-win-rate":
    case "experiments-status":
    case "experiment-traffic":
    case "metric-exploration":
    case "fact-table-exploration":
    case "data-source-exploration":
    case "sql-exploration":
    case "funnel-exploration":
    default:
      return apiBlock;
  }
}

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

// The size a block gets when nothing placed it: KPI tiles go three to a row, charts two, the rest full width.
function autoSize(
  block: DashboardBlockInterface | CreateDashboardBlockInterface,
  cols: number,
): { w: number; h: number } {
  const config =
    "config" in block && block.type !== "funnel-exploration"
      ? block.config
      : null;
  const chartType = config?.chartType;
  const bounds = getBlockSizeBoundsForBlock(block);
  const { w, h } = isBigNumberTiles(config ?? undefined)
    ? bounds
    : chartType === "bigNumber"
      ? // Tall enough for the value, its caption and a description line without scrolling.
        { w: 8, h: 7 }
      : chartType && !/table/i.test(chartType)
        ? { w: 12, h: 8 }
        : bounds;
  // Never below the height the grid draws, or the stored size and the one on screen differ.
  return { w: clamp(w, 1, cols), h: Math.max(1, h, bounds.minH ?? 0) };
}

// Normalize block layouts: clamp w/x/y to grid bounds, and place blocks
// without a layout beneath the rest. "stack" gives each its type's default size
// on a row of its own; "pack" (drafts) puts alike blocks on a row stretched to
// fill the grid, and "join" may also resize the bottom row's blocks to share it with a new one. Height is intentionally unclamped - users
// can grow a block as tall as they need. Per-type drag/resize minimums are
// NOT persisted - they live in DEFAULT_BLOCK_SIZE_BY_TYPE and are injected at
// render time on the client.
export function normalizeLayouts<
  T extends DashboardBlockInterface | CreateDashboardBlockInterface,
>(
  blocks: T[],
  cols: number = DASHBOARD_GRID_COLS,
  place: "stack" | "pack" | "join" = "stack",
): T[] {
  let nextY = 0;
  const out = blocks.map((block) => {
    if (!block.layout) return block;
    const w = clamp(block.layout.w, 1, cols);
    const h = Math.max(1, block.layout.h);
    const x = clamp(block.layout.x, 0, Math.max(0, cols - w));
    const y = Math.max(0, block.layout.y);
    const layout: BlockLayout = {
      x,
      y,
      w,
      h,
      ...(block.layout.static ? { static: true } : {}),
    };
    nextY = Math.max(nextY, y + h);
    return { ...block, layout };
  });

  type Row = { y: number; w: number; h: number; ids: number[] };
  let row: Row | null = null;

  // A new block joins the bottom row when that row is full of blocks like it.
  // ponytail: a row the user sized by hand is re-split too; track auto-placed rows if that annoys.
  const bottom = out.flatMap((b, i) =>
    b.layout && b.layout.y + b.layout.h === nextY ? [i] : [],
  );
  const first = place === "join" && bottom.length ? out[bottom[0]] : null;
  if (first?.layout) {
    const { y, h } = first.layout;
    const size = autoSize(first, cols);
    const alike = bottom.every((i) => {
      const b = out[i];
      const s = autoSize(b, cols);
      return (
        b.layout?.y === y &&
        !b.layout.static &&
        s.w === size.w &&
        s.h === size.h
      );
    });
    const width = bottom.reduce((sum, i) => sum + (out[i].layout?.w ?? 0), 0);
    if (alike && size.w < cols && size.h === h && width === cols) {
      row = {
        y,
        ...size,
        ids: [...bottom].sort(
          (a, b) => (out[a].layout?.x ?? 0) - (out[b].layout?.x ?? 0),
        ),
      };
    }
  }

  out.forEach((block, idx) => {
    if (block.layout) return;
    if (place === "stack") {
      const d = getBlockSizeBoundsForBlock(block);
      const h = Math.max(1, d.h);
      out[idx] = {
        ...block,
        layout: { x: 0, y: nextY, w: clamp(d.w, 1, cols), h },
      };
      nextY += h;
      return;
    }
    const size = autoSize(block, cols);
    if (
      !row ||
      row.w !== size.w ||
      row.h !== size.h ||
      (row.ids.length + 1) * size.w > cols
    ) {
      row = { y: nextY, ...size, ids: [] };
      nextY += size.h;
    }
    row.ids.push(idx);
    const { y, h, ids } = row;
    ids.forEach((id, i) => {
      const x = Math.floor((cols * i) / ids.length);
      const w = Math.floor((cols * (i + 1)) / ids.length) - x;
      out[id] = { ...out[id], layout: { x, y, w, h } };
    });
  });
  return out;
}

// Fills the space a removed block leaves: its row-mates stretch across a row that was full, and an emptied row closes up.
export function closeLayoutGap<
  T extends DashboardBlockInterface | CreateDashboardBlockInterface,
>(
  blocks: T[],
  gone: BlockLayout | undefined,
  cols: number = DASHBOARD_GRID_COLS,
): T[] {
  if (!gone) return blocks;
  const mates = blocks
    .filter((b) => b.layout?.y === gone.y)
    .sort((a, b) => (a.layout?.x ?? 0) - (b.layout?.x ?? 0));
  if (mates.length) {
    const width = mates.reduce((sum, b) => sum + (b.layout?.w ?? 0), gone.w);
    const floor = Math.max(
      gone.y + gone.h,
      ...mates.map((b) => gone.y + (b.layout?.h ?? 0)),
    );
    // Something stacked beside the mates would end up under them.
    const stacked = blocks.some(
      (b) =>
        !mates.includes(b) &&
        b.layout &&
        b.layout.y < floor &&
        b.layout.y + b.layout.h > gone.y,
    );
    if (width !== cols || stacked) return blocks;
    return blocks.map((b) => {
      const i = mates.indexOf(b);
      if (i < 0 || !b.layout) return b;
      const x = Math.floor((cols * i) / mates.length);
      const w = Math.floor((cols * (i + 1)) / mates.length) - x;
      return { ...b, layout: { ...b.layout, x, w } };
    });
  }
  const bottom = gone.y + gone.h;
  const crossed = blocks.some(
    (b) => b.layout && b.layout.y < bottom && b.layout.y + b.layout.h > gone.y,
  );
  if (crossed) return blocks;
  return blocks.map((b) =>
    b.layout && b.layout.y >= bottom
      ? { ...b, layout: { ...b.layout, y: b.layout.y - gone.h } }
      : b,
  );
}

const overlaps = (a: BlockLayout, b: BlockLayout) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// Undoes closeLayoutGap for a block put back at `back`: blocks still where the close left them return to `before`; any other block in the way moves down.
// ponytail: replays one removal; after several, row-mates are moved clear rather than put back as published.
export function reopenLayoutGap<
  T extends DashboardBlockInterface | CreateDashboardBlockInterface,
>(
  blocks: T[],
  back: BlockLayout,
  before: (block: T) => BlockLayout | undefined,
  cols: number = DASHBOARD_GRID_COLS,
): T[] {
  const kept = blocks.filter((b) => before(b));
  const closed = closeLayoutGap(
    kept.map((b) => ({ ...b, layout: before(b) })),
    back,
    cols,
  );
  const out = [...blocks];
  // The returning block and the ones put back hold their place; the rest settle around them, top down.
  const placed = [back];
  const rest: number[] = [];
  blocks.forEach((b, i) => {
    const was = before(b);
    const k = kept.indexOf(b);
    if (was && isEqual(b.layout, closed[k].layout)) {
      out[i] = { ...b, layout: was };
      placed.push(was);
    } else if (b.layout) rest.push(i);
  });
  rest
    .sort((a, b) => (out[a].layout?.y ?? 0) - (out[b].layout?.y ?? 0) || a - b)
    .forEach((i) => {
      let layout = out[i].layout as BlockLayout;
      for (;;) {
        const hit = placed.filter((p) => overlaps(p, layout));
        if (!hit.length) break;
        layout = { ...layout, y: Math.max(...hit.map((p) => p.y + p.h)) };
      }
      placed.push(layout);
      out[i] = { ...out[i], layout };
    });
  return out;
}
