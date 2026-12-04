import { UseFormReturn } from "react-hook-form";
import { Box } from "@radix-ui/themes";
import { FactTableDefinition } from "shared/types/fact-table";
import { CreateFactMetricFormProps } from "@/services/metrics";
import {
  PageSection,
  WIDE_FIELD_WIDTH,
} from "@/components/FactTables/MetricEditor/cardLayout";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
import MultiSelectField from "@/ui/MultiSelectField";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import { useUnsavedChanges } from "@/components/FactTables/MetricEditor/metricChanges";

const AUTO_SLICES_ID = "metric-auto-slices";

// Which fact table columns experiment results break this metric down by
// (e.g. Revenue by device: desktop / mobile / other).
export default function MetricSlices({
  form,
  factTable,
  canEdit,
}: {
  form: UseFormReturn<CreateFactMetricFormProps>;
  factTable: FactTableDefinition;
  canEdit: boolean;
}) {
  const sliceColumns = factTable.columns.filter(
    (c) =>
      c.isAutoSliceColumn &&
      !c.deleted &&
      !factTable.userIdTypes.includes(c.column),
  );
  const selected = form.watch("metricAutoSlices") || [];
  const changed = useUnsavedChanges();
  const noColumns = (
    <Text color="text-mid">
      No slice columns on this fact table.{" "}
      <Link href={`/fact-tables/${factTable.id}`}>Add one</Link>
    </Text>
  );

  return (
    <PageSection
      name="slices"
      title="Auto Slices"
      description="Break experiment results down by a column, such as revenue by device"
    >
      {canEdit ? (
        sliceColumns.length ? (
          <SetupFieldRow
            label="Columns"
            htmlFor={AUTO_SLICES_ID}
            changed={changed("metricAutoSlices")}
          >
            <Box width={WIDE_FIELD_WIDTH}>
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
            </Box>
          </SetupFieldRow>
        ) : (
          <SetupFieldRow label="Columns" content="text">
            {noColumns}
          </SetupFieldRow>
        )
      ) : (
        <SetupFieldRow label="Columns" content="text">
          {selected.length ? (
            <Text>
              {selected
                .map(
                  (col) =>
                    factTable.columns.find((c) => c.column === col)?.name ||
                    col,
                )
                .join(", ")}
            </Text>
          ) : sliceColumns.length ? (
            <Text color="text-low">None</Text>
          ) : (
            noColumns
          )}
        </SetupFieldRow>
      )}
    </PageSection>
  );
}
