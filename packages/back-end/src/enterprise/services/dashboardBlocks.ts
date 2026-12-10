import { v4 as uuidv4 } from "uuid";
import uniqid from "uniqid";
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

// Normalize block layouts: fill in per-type defaults for blocks without a
// layout (stacked beneath existing blocks) and clamp w/x/y to grid bounds.
// Height is intentionally unclamped - users can grow a block as tall as they
// need. Per-type drag/resize minimums are NOT persisted - they live in
// DEFAULT_BLOCK_SIZE_BY_TYPE and are injected at render time on the client.
export function normalizeLayouts<
  T extends DashboardBlockInterface | CreateDashboardBlockInterface,
>(blocks: T[], cols: number = DASHBOARD_GRID_COLS): T[] {
  // Find the largest y+h among blocks that already have a layout; new blocks
  // get stacked below this so we never overlap existing content.
  let nextY = 0;
  const clampedExisting = blocks.map((block) => {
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

  return clampedExisting.map((block) => {
    if (block.layout) return block;
    const defaults = getBlockSizeBoundsForBlock(block);
    const w = clamp(defaults.w, 1, cols);
    const h = Math.max(1, defaults.h);
    const layout: BlockLayout = {
      x: 0,
      y: nextY,
      w,
      h,
    };
    nextY += h;
    return { ...block, layout };
  });
}
