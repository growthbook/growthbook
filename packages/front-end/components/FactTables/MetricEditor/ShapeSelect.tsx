import { Box } from "@radix-ui/themes";
import { FactTableDefinition } from "shared/types/fact-table";
import { Select, SelectItem } from "@/ui/Select";
import { availableShapes, RatioShape } from "./metricFormTranslation";

export const SHAPE_LABELS: Record<RatioShape, string> = {
  count: "Count",
  sum: "Sum",
  max: "Max",
  distinct: "Count distinct",
  days: "Active days",
  users: "Unique users",
};

// hasCountDistinctHLL is required, not defaulted: forgetting it would
// silently offer "Count distinct" on a datasource that can't run it.
export default function ShapeSelect({
  value,
  onChange,
  shapes,
  factTable,
  hasCountDistinctHLL,
  label = "Shape",
  width,
}: {
  value: RatioShape;
  onChange: (shape: RatioShape) => void;
  shapes: readonly RatioShape[];
  factTable: FactTableDefinition | null;
  hasCountDistinctHLL: boolean;
  label?: string;
  // Set for a control beside others in a row, which names it instead.
  width?: string;
}) {
  const options = availableShapes(shapes, factTable, {
    hasCountDistinctHLL: () => hasCountDistinctHLL,
  });

  const select = (
    <Select
      label={width ? undefined : label}
      aria-label={width ? label : undefined}
      value={value}
      setValue={(v) => onChange(v as RatioShape)}
    >
      {options.map((shape) => (
        <SelectItem key={shape} value={shape}>
          {SHAPE_LABELS[shape]}
        </SelectItem>
      ))}
    </Select>
  );
  return width ? <Box width={width}>{select}</Box> : select;
}
