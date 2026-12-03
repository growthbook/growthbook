import { UseFormReturn } from "react-hook-form";
import { FactTableDefinition } from "shared/types/fact-table";
import { CreateFactMetricFormProps } from "@/services/metrics";
import SectionFrame from "@/components/SectionFrame";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
import MultiSelectField from "@/ui/MultiSelectField";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import {
  CardEditButton,
  revealsQuickEdit,
} from "@/components/Experiment/TabbedPage/QuickEditButton";

export const AUTO_SLICES_ID = "metric-auto-slices";
export const AUTO_SLICES_CARD_ID = "metric-auto-slices-card";

// Which fact table columns experiment results break this metric down by
// (e.g. Revenue by device: desktop / mobile / other).
export default function MetricSlices({
  form,
  factTable,
  canEdit,
  onEdit = null,
}: {
  form: UseFormReturn<CreateFactMetricFormProps>;
  factTable: FactTableDefinition;
  canEdit: boolean;
  // Opens page edit mode; null without edit access.
  onEdit?: (() => void) | null;
}) {
  const sliceColumns = factTable.columns.filter(
    (c) =>
      c.isAutoSliceColumn &&
      !c.deleted &&
      !factTable.userIdTypes.includes(c.column),
  );
  const selected = form.watch("metricAutoSlices") || [];
  // Nothing to pick from without slice columns.
  const editable = !canEdit && sliceColumns.length ? onEdit : null;
  const noColumns = (
    <Text color="text-mid">
      No slice columns on this fact table.{" "}
      <Link href={`/fact-tables/${factTable.id}`}>Add one</Link>
    </Text>
  );

  return (
    <SectionFrame
      id={AUTO_SLICES_CARD_ID}
      slim
      title="Auto Slices"
      className={editable ? revealsQuickEdit : undefined}
      actions={editable ? <CardEditButton onClick={editable} /> : null}
      description="Break experiment results down by a column, such as revenue by device"
    >
      {canEdit ? (
        sliceColumns.length ? (
          <SetupFieldRow label="Columns" htmlFor={AUTO_SLICES_ID}>
            <MultiSelectField
              id={AUTO_SLICES_ID}
              aria-label="Columns"
              value={selected}
              onChange={(metricAutoSlices) =>
                form.setValue("metricAutoSlices", metricAutoSlices)
              }
              options={sliceColumns.map((c) => ({
                label: c.name || c.column,
                value: c.column,
              }))}
              placeholder="Select columns to slice by"
            />
          </SetupFieldRow>
        ) : (
          <SetupFieldRow label="Columns" content="text">
            {noColumns}
          </SetupFieldRow>
        )
      ) : (
        <SetupFieldRow label="Columns" content="text">
          {selected.length || sliceColumns.length ? (
            selected.length ? (
              <Text>
                {selected
                  .map(
                    (col) =>
                      factTable.columns.find((c) => c.column === col)?.name ||
                      col,
                  )
                  .join(", ")}
              </Text>
            ) : (
              <Text color="text-low">None</Text>
            )
          ) : (
            noColumns
          )}
        </SetupFieldRow>
      )}
    </SectionFrame>
  );
}
