import type { IconType } from "react-icons";
import { PiChartLineUp, PiFlag, PiFlask, PiUsersThree } from "react-icons/pi";

export type ItemType = "experiment" | "feature-flag" | "metric" | "saved-group";

export const ITEM_TYPES: Record<
  ItemType,
  { label: string; Icon: IconType; mono: boolean }
> = {
  experiment: { label: "Experiment", Icon: PiFlask, mono: false },
  "feature-flag": { label: "Feature Flag", Icon: PiFlag, mono: true },
  metric: { label: "Metric", Icon: PiChartLineUp, mono: false },
  "saved-group": { label: "Saved Group", Icon: PiUsersThree, mono: false },
};
