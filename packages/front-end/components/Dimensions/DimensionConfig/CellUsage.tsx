import { Progress } from "@radix-ui/themes";
import { MAX_PRECOMPUTED_DIMENSION_CELLS } from "shared/experiments";
import Text from "@/ui/Text";
import styles from "./CellUsage.module.scss";

const LIMIT = MAX_PRECOMPUTED_DIMENSION_CELLS.toLocaleString();

export function CellUsageBar({
  cells,
  overLimit,
  label,
}: {
  cells: number;
  overLimit: boolean;
  label: string;
}) {
  return (
    <Progress
      size="2"
      color={overLimit ? "amber" : "gray"}
      value={Math.min(100, (cells / MAX_PRECOMPUTED_DIMENSION_CELLS) * 100)}
      aria-label={label}
      getValueLabel={() => `${cells.toLocaleString()} of ${LIMIT} cells`}
    />
  );
}

export function CellUsageText({
  cells,
  overLimit,
  size,
}: {
  cells: number;
  overLimit: boolean;
  size?: "sm" | "md";
}) {
  return (
    <Text size={size} color="text-low">
      <span className={overLimit ? styles.overLimit : undefined}>
        <Text
          size={size}
          weight="medium"
          color={overLimit ? undefined : "text-high"}
        >
          {cells.toLocaleString()}
        </Text>
      </span>{" "}
      / {LIMIT} cells
    </Text>
  );
}
