import { useMemo } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { reconcileInlineFilterPrompts } from "shared/experiments";
import type { RetentionEvent } from "shared/validators";
import type { RowFilter } from "shared/types/fact-table";
import Text from "@/ui/Text";
import SelectField from "@/components/Forms/SelectField";
import { factTableToColumnSource } from "@/components/FactTables/rowFilterUtils";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useExplorerContext } from "@/enterprise/components/ProductAnalytics/ExplorerContext";
import { getInitialInlineFilters } from "@/enterprise/components/ProductAnalytics/util";
import { ExplorerRowFilterInput } from "./ExplorerRowFilterInput";

export default function RetentionEventSection({
  title,
  description,
  event,
  onChange,
}: {
  title: string;
  description: string;
  event: RetentionEvent;
  onChange: (update: (event: RetentionEvent) => RetentionEvent) => void;
}) {
  const { draftExploreState } = useExplorerContext();
  const { factTables, getFactTableById } = useDefinitions();

  const availableFactTables = useMemo(
    () =>
      factTables.filter((ft) => ft.datasource === draftExploreState.datasource),
    [factTables, draftExploreState.datasource],
  );
  const factTable = event.factTableId
    ? getFactTableById(event.factTableId)
    : null;
  const columnSource = useMemo(
    () => (factTable ? factTableToColumnSource(factTable) : null),
    [factTable],
  );

  const handleFactTableChange = (factTableId: string) => {
    onChange((prev) => {
      const newFactTable = factTableId ? getFactTableById(factTableId) : null;
      const columns = new Set(
        (newFactTable?.columns ?? []).map((c) => c.column),
      );
      // Keep filters the new fact table can still evaluate.
      const kept = prev.rowFilters.filter(
        (f) =>
          f.operator === "sql_expr" ||
          f.operator === "saved_filter" ||
          !f.column ||
          columns.has(f.column),
      );
      return {
        factTableId: factTableId || null,
        rowFilters: newFactTable
          ? getInitialInlineFilters(newFactTable, kept)
          : kept,
      };
    });
  };

  const handleFiltersChange = (filters: RowFilter[]) => {
    onChange((prev) => ({
      ...prev,
      rowFilters: factTable
        ? reconcileInlineFilterPrompts(factTable, prev.rowFilters, filters)
        : filters,
    }));
  };

  return (
    <Flex
      direction="column"
      gap="2"
      p="3"
      style={{
        border: "1px solid var(--gray-a3)",
        borderRadius: "var(--radius-4)",
        backgroundColor: "var(--color-panel-translucent)",
      }}
    >
      <Flex direction="column" gap="1">
        <Text weight="medium">{title}</Text>
        <Text size="sm" color="text-low">
          {description}
        </Text>
      </Flex>
      <SelectField
        value={event.factTableId ?? ""}
        onChange={handleFactTableChange}
        options={availableFactTables.map((ft) => ({
          label: ft.name,
          value: ft.id,
        }))}
        placeholder="Select fact table..."
        forceUndefinedValueToNull
      />
      {columnSource && (
        <Box mt="1">
          <ExplorerRowFilterInput
            columnSource={columnSource}
            value={event.rowFilters}
            setValue={handleFiltersChange}
          />
        </Box>
      )}
    </Flex>
  );
}
