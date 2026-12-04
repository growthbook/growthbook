import type { IconType } from "react-icons";
import { PiFlag, PiFlask } from "react-icons/pi";

export type ItemType = "experiment" | "feature-flag";

export const ITEM_TYPES: Record<
  ItemType,
  { label: string; Icon: IconType; mono: boolean }
> = {
  experiment: { label: "Experiment", Icon: PiFlask, mono: false },
  "feature-flag": { label: "Feature Flag", Icon: PiFlag, mono: true },
};
