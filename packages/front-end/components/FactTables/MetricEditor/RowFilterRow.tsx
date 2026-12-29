import { FactTableDefinition, RowFilter } from "shared/types/fact-table";
import { reconcileInlineFilterPrompts } from "shared/experiments";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import { RowFilterInput } from "@/components/FactTables/RowFilterInput";
import { FilterBadges } from "./FilterSummary";
import { Muted } from "./cardLayout";

export default function RowFilterRow({
  value,
  onChange,
  factTable,
  canEdit,
  changed = false,
}: {
  value: RowFilter[];
  onChange: (value: RowFilter[]) => void;
  factTable: FactTableDefinition | null;
  canEdit: boolean;
  changed?: boolean;
}) {
  if (!canEdit) {
    return (
      <SetupFieldRow label="Row filter" content="text">
        {value.length ? (
          <FilterBadges rowFilters={value} factTable={factTable} />
        ) : (
          <Muted>None</Muted>
        )}
      </SetupFieldRow>
    );
  }
  if (!factTable) return null;
  return (
    // Level with the first filter, or with the add actions when there's none.
    <SetupFieldRow
      label="Row filter"
      changed={changed}
      {...(value.length
        ? { content: "field" as const }
        : { labelAlign: "center" as const })}
    >
      <RowFilterInput
        hideLabel
        factTable={factTable}
        value={value}
        setValue={(rowFilters) =>
          onChange(reconcileInlineFilterPrompts(factTable, value, rowFilters))
        }
      />
    </SetupFieldRow>
  );
}
