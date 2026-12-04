import type { IconType } from "react-icons";
import { PiFlag, PiFlask } from "react-icons/pi";

export type ItemType = "experiment" | "feature-flag";

// Icon, accessible name, and key font for each kind of row on Home.
export const ITEM_TYPES: Record<
  ItemType,
  { label: string; Icon: IconType; mono: boolean }
> = {
  // Experiment rows show the name, Feature Flag rows show the key.
  experiment: { label: "Experiment", Icon: PiFlask, mono: false },
  "feature-flag": { label: "Feature Flag", Icon: PiFlag, mono: true },
};
