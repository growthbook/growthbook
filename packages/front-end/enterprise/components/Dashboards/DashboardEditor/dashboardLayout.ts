import {
  DASHBOARD_GRID_COLS,
  DASHBOARD_GRID_ROW_HEIGHT_DEFAULT,
  DashboardBlockInterface,
  DashboardBlockInterfaceOrData,
  DashboardBlockType,
  getBlockSizeBounds,
  getBlockSizeBoundsForBlock,
} from "shared/enterprise";
import { LayoutItem } from "react-grid-layout";
import {
  datasetHasValues,
  KPI_TILES_CHART_TYPE,
  type ExplorationConfig,
} from "shared/validators";
import { BIG_NUMBER_TILES_MAX_COLUMNS } from "@/enterprise/components/ProductAnalytics/util";

export const DASHBOARD_GRID_MARGIN = 12;

// The title and padding around a block's content.
export const BLOCK_CHROME_PX = 60;

// One row of Big Numbers tiles: padding, label, value and delta line.
const BIG_NUMBER_TILE_ROW_PX = 110;

export type BlockInsertionPlacement = "before" | "after" | "gap";

export type AddBlockOptions = {
  index?: number;
  placement?: BlockInsertionPlacement;
  initialLayout?: NonNullable<DashboardBlockInterface["layout"]>;
};

export type DashboardGridGap = {
  x: number;
  y: number;
  w: number;
  h: number;
  insertIndex: number;
};

type DashboardBlock = DashboardBlockInterfaceOrData<DashboardBlockInterface>;

function insertAtIndex(
  blocks: DashboardBlock[],
  block: DashboardBlock,
  index: number,
): DashboardBlock[] {
  return [...blocks.slice(0, index), block, ...blocks.slice(index)];
}

function tryInsertInAnchorRow({
  blocks,
  block,
  index,
  placement,
}: {
  blocks: DashboardBlock[];
  block: DashboardBlock;
  index: number;
  placement: Exclude<BlockInsertionPlacement, "gap">;
}): DashboardBlock[] | null {
  const anchorIndex = placement === "before" ? index : index - 1;
  const anchorLayout =
    anchorIndex >= 0 ? blocks[anchorIndex]?.layout : undefined;
  if (!anchorLayout) return null;

  const bounds = getBlockSizeBoundsForBlock(block);
  const inferredWidth = block.layout?.w ?? anchorLayout.w;
  const inferredHeight = block.layout?.h ?? anchorLayout.h;
  if (inferredWidth < bounds.minW || inferredHeight < bounds.minH) return null;
  const insertionBottom = anchorLayout.y + inferredHeight;
  const rowBlocks = blocks.filter((existingBlock) => {
    const layout = existingBlock.layout;
    return (
      layout &&
      layout.y < insertionBottom &&
      layout.y + layout.h > anchorLayout.y
    );
  });

  const precedingRowEnd = rowBlocks.reduce((maxX, existingBlock) => {
    if (!existingBlock.layout || existingBlock.layout.x >= anchorLayout.x) {
      return maxX;
    }
    return Math.max(maxX, existingBlock.layout.x + existingBlock.layout.w);
  }, 0);
  const insertionX =
    placement === "before" ? precedingRowEnd : anchorLayout.x + anchorLayout.w;
  const insertionEnd = insertionX + inferredWidth;
  const firstOverlappingX = rowBlocks.reduce((minX, existingBlock) => {
    if (
      !existingBlock.layout ||
      existingBlock.layout.x >= insertionEnd ||
      existingBlock.layout.x + existingBlock.layout.w <= insertionX
    ) {
      return minX;
    }
    return Math.min(minX, existingBlock.layout.x);
  }, Number.POSITIVE_INFINITY);
  const shiftX = Number.isFinite(firstOverlappingX)
    ? insertionEnd - firstOverlappingX
    : 0;
  const furthestEdge = rowBlocks.reduce((maxX, existingBlock) => {
    if (!existingBlock.layout) return maxX;
    const shiftedX =
      shiftX > 0 && existingBlock.layout.x >= firstOverlappingX
        ? existingBlock.layout.x + shiftX
        : existingBlock.layout.x;
    return Math.max(maxX, shiftedX + existingBlock.layout.w);
  }, insertionEnd);
  if (furthestEdge > DASHBOARD_GRID_COLS) return null;

  const blocksWithShiftedRow = blocks.map((existingBlock) => {
    if (
      !existingBlock.layout ||
      existingBlock.layout.y >= insertionBottom ||
      existingBlock.layout.y + existingBlock.layout.h <= anchorLayout.y ||
      shiftX === 0 ||
      existingBlock.layout.x < firstOverlappingX
    ) {
      return existingBlock;
    }
    return {
      ...existingBlock,
      layout: {
        ...existingBlock.layout,
        x: existingBlock.layout.x + shiftX,
      },
    };
  });

  return insertAtIndex(
    blocksWithShiftedRow,
    {
      ...block,
      layout: {
        x: insertionX,
        y: anchorLayout.y,
        w: inferredWidth,
        h: inferredHeight,
      },
    },
    index,
  );
}

function getVerticalBand(
  blocks: DashboardBlock[],
  anchor: NonNullable<DashboardBlock["layout"]>,
) {
  let top = anchor.y;
  let bottom = anchor.y + anchor.h;
  let expanded = true;

  while (expanded) {
    expanded = false;
    blocks.forEach((block) => {
      const layout = block.layout;
      if (!layout || layout.y >= bottom || layout.y + layout.h <= top) return;
      const nextTop = Math.min(top, layout.y);
      const nextBottom = Math.max(bottom, layout.y + layout.h);
      if (nextTop !== top || nextBottom !== bottom) {
        top = nextTop;
        bottom = nextBottom;
        expanded = true;
      }
    });
  }

  return { top, bottom };
}

function insertInNewRow(
  blocks: DashboardBlock[],
  block: DashboardBlock,
  index: number,
  placement?: Exclude<BlockInsertionPlacement, "gap">,
): DashboardBlock[] {
  const bounds = getBlockSizeBoundsForBlock(block);
  const w = block.layout?.w ?? bounds.w;
  const h = block.layout?.h ?? bounds.h;
  const anchorIndex =
    placement === "before"
      ? index
      : placement === "after"
        ? index - 1
        : undefined;
  const anchorLayout =
    anchorIndex !== undefined && anchorIndex >= 0
      ? blocks[anchorIndex]?.layout
      : undefined;
  const band = anchorLayout ? getVerticalBand(blocks, anchorLayout) : null;
  const insertionY = band
    ? placement === "before"
      ? band.top
      : band.bottom
    : blocks.reduce((maxY, existingBlock) => {
        if (!existingBlock.layout) return maxY;
        return Math.max(maxY, existingBlock.layout.y + existingBlock.layout.h);
      }, 0);
  const shiftedBlocks = blocks.map((existingBlock) => {
    if (!band || !existingBlock.layout || existingBlock.layout.y < insertionY) {
      return existingBlock;
    }
    return {
      ...existingBlock,
      layout: {
        ...existingBlock.layout,
        y: existingBlock.layout.y + h,
      },
    };
  });

  return insertAtIndex(
    shiftedBlocks,
    {
      ...block,
      layout: {
        x: 0,
        y: insertionY,
        w: Math.min(w, DASHBOARD_GRID_COLS),
        h,
      },
    },
    index,
  );
}

export function insertBlockAtIndex(
  blocks: DashboardBlock[],
  block: DashboardBlock,
  index: number,
  placement?: BlockInsertionPlacement,
): DashboardBlock[] {
  if (placement === "gap" && block.layout) {
    return insertAtIndex(blocks, block, index);
  }
  if (blocks.some((existingBlock) => !existingBlock.layout)) {
    return block.layout
      ? insertInNewRow(blocks, block, index)
      : insertAtIndex(blocks, block, index);
  }
  if (placement === "before" || placement === "after") {
    const rowInsertion = tryInsertInAnchorRow({
      blocks,
      block,
      index,
      placement,
    });
    if (rowInsertion) return rowInsertion;
  }
  return insertInNewRow(
    blocks,
    block,
    index,
    placement === "before" || placement === "after" ? placement : undefined,
  );
}

export function getHorizontalGridGaps(
  layout: readonly LayoutItem[],
): DashboardGridGap[] {
  const rows = new Map<number, Array<{ item: LayoutItem; index: number }>>();
  layout.forEach((item, index) => {
    const row = rows.get(item.y) ?? [];
    row.push({ item, index });
    rows.set(item.y, row);
  });

  const isEmptyRectangle = (gap: DashboardGridGap): boolean =>
    layout.every(
      (item) =>
        gap.x + gap.w <= item.x ||
        gap.x >= item.x + item.w ||
        gap.y + gap.h <= item.y ||
        gap.y >= item.y + item.h,
    );

  return [...rows.entries()].flatMap(([y, row]) => {
    const sortedRow = [...row].sort((a, b) => a.item.x - b.item.x);
    const h = Math.min(...sortedRow.map(({ item }) => item.h));
    const gaps: DashboardGridGap[] = [];
    let nextX = 0;

    sortedRow.forEach(({ item, index }) => {
      if (item.x > nextX) {
        gaps.push({
          x: nextX,
          y,
          w: item.x - nextX,
          h,
          insertIndex: index,
        });
      }
      nextX = Math.max(nextX, item.x + item.w);
    });

    const lastBlock = sortedRow[sortedRow.length - 1];
    if (lastBlock && nextX < DASHBOARD_GRID_COLS) {
      gaps.push({
        x: nextX,
        y,
        w: DASHBOARD_GRID_COLS - nextX,
        h,
        insertIndex: lastBlock.index + 1,
      });
    }

    return gaps.filter(isEmptyRectangle);
  });
}

export function blockFitsGap(
  blockType: DashboardBlockType,
  gap: DashboardGridGap,
): boolean {
  const bounds = getBlockSizeBounds(blockType);
  return bounds.minW <= gap.w && bounds.minH <= gap.h;
}

export function gridRowsToPixels(rows: number, rowHeight: number) {
  return rows * rowHeight + (rows - 1) * DASHBOARD_GRID_MARGIN;
}

/**
 * A block's height in grid rows after it switches to Big Numbers tiles. The row count
 * assumes 4 tiles per row, which only a full-width block is sure to fit, so
 * only a full-width block with one row of tiles shrinks. Otherwise the block
 * only grows, to fit its rows of tiles.
 */
export function getBigNumberTilesBlockHeight(
  tileCount: number,
  layout: { w: number; h: number },
): number {
  const tileRows = Math.max(
    1,
    Math.ceil(tileCount / BIG_NUMBER_TILES_MAX_COLUMNS),
  );
  const neededPx = BLOCK_CHROME_PX + tileRows * BIG_NUMBER_TILE_ROW_PX;
  const neededHeight = Math.ceil(
    (neededPx + DASHBOARD_GRID_MARGIN) /
      (DASHBOARD_GRID_ROW_HEIGHT_DEFAULT + DASHBOARD_GRID_MARGIN),
  );
  return tileRows === 1 && layout.w === DASHBOARD_GRID_COLS
    ? Math.min(layout.h, neededHeight)
    : Math.max(layout.h, neededHeight);
}

type BigNumberTilesConfig = Pick<ExplorationConfig, "chartType" | "dataset">;

const tileCount = (config: BigNumberTilesConfig) =>
  datasetHasValues(config.dataset) ? config.dataset.values.length : 0;

/**
 * The block height after a config edit, or null to keep it: set when a block
 * switches to Big Numbers tiles, and again whenever its tile count changes.
 */
export function getBigNumberTilesHeightAfterEdit(
  prev: BigNumberTilesConfig | undefined,
  next: BigNumberTilesConfig,
  layout: { w: number; h: number },
): number | null {
  if (next.chartType !== KPI_TILES_CHART_TYPE) return null;
  if (
    prev?.chartType === KPI_TILES_CHART_TYPE &&
    tileCount(prev) === tileCount(next)
  ) {
    return null;
  }
  return getBigNumberTilesBlockHeight(tileCount(next), layout);
}

export function gridRectToPixels({
  rect,
  containerWidth,
  rowHeight,
}: {
  rect: Pick<DashboardGridGap, "x" | "y" | "w" | "h">;
  containerWidth: number;
  rowHeight: number;
}) {
  const columnWidth =
    (containerWidth - DASHBOARD_GRID_MARGIN * (DASHBOARD_GRID_COLS - 1)) /
    DASHBOARD_GRID_COLS;
  return {
    left: rect.x * (columnWidth + DASHBOARD_GRID_MARGIN),
    top: rect.y * (rowHeight + DASHBOARD_GRID_MARGIN),
    width: rect.w * columnWidth + (rect.w - 1) * DASHBOARD_GRID_MARGIN,
    height: gridRowsToPixels(rect.h, rowHeight),
  };
}
