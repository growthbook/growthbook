import React, { useMemo, useState } from "react";
import { reconcileInlineFilterPrompts } from "shared/experiments";
import { Flex, Box, TextField } from "@radix-ui/themes";
import {
  PiX,
  PiPencilSimple,
  PiCaretDown,
  PiCaretUp,
  PiUserFill,
} from "react-icons/pi";
import { z } from "zod";
import { rowFilterValidator } from "shared/validators";
import { useDefinitions } from "@/services/DefinitionsContext";
import useFullFactTable from "@/hooks/useFullFactTable";
import Button from "@/ui/Button";
import Collapse from "@/ui/Collapse";
import { DropdownMenu, DropdownMenuItem } from "@/ui/DropdownMenu";
import { useExplorerContext } from "@/enterprise/components/ProductAnalytics/ExplorerContext";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import {
  factTableToColumnSource,
  columnTypesToColumnSource,
} from "@/components/FactTables/rowFilterUtils";
import styles from "./ValueCard.module.scss";
import { ExplorerRowFilterInput } from "./ExplorerRowFilterInput";

type RowFilter = z.infer<typeof rowFilterValidator>;

export default function ValueCard({
  index,
  children,
  filterActions,
  readOnlyUnit = null,
}: {
  index: number;
  children: React.ReactNode;
  /** Rendered beside the add-filter buttons. */
  filterActions?: React.ReactNode;
  /** Metric charts saved with mixed units show each card's unit here. */
  readOnlyUnit?: string | null;
}) {
  const { draftExploreState, updateValueInDataset, deleteValueFromDataset } =
    useExplorerContext();
  const { getFactMetricById } = useDefinitions();

  // ValueCard is only mounted from metric/fact_table/data_source tabs —
  // funnels manage their own step UI. The hooks below must run unconditionally,
  // so we narrow defensively but defer the early return until after them.
  const isValuesDataset =
    draftExploreState.dataset.type !== "funnel" &&
    draftExploreState.dataset.type !== "journey";
  const dataset = isValuesDataset
    ? (draftExploreState.dataset as Exclude<
        typeof draftExploreState.dataset,
        { type: "funnel" } | { type: "journey" }
      >)
    : null;
  const value = dataset?.values[index];
  const name = value?.name ?? "";
  const filters = value && "rowFilters" in value ? value.rowFilters : [];

  const [isEditing, setIsEditing] = useState(false);
  const [editValue, setEditValue] = useState(name);
  const [unitDropdownOpen, setUnitDropdownOpen] = useState(false);
  const [isCollapsed, setIsCollapsed] = useState(false);

  // Column filters need full columns (jsonFields), which the slimmed
  // definitions omit, so fetch the full fact table by id
  const factTableId =
    draftExploreState.dataset?.type === "fact_table"
      ? (draftExploreState.dataset.factTableId ?? "")
      : draftExploreState.dataset?.type === "metric"
        ? (getFactMetricById(
            draftExploreState.dataset.values[index].metricId ?? "",
          )?.numerator?.factTableId ?? "")
        : "";
  const { factTable } = useFullFactTable(factTableId);

  const columnSource = useMemo(() => {
    if (factTable) {
      return factTableToColumnSource(factTable);
    }
    if (
      (draftExploreState.dataset.type === "data_source" ||
        draftExploreState.dataset.type === "sql") &&
      draftExploreState.dataset.columnTypes &&
      Object.keys(draftExploreState.dataset.columnTypes).length > 0
    ) {
      return columnTypesToColumnSource(
        draftExploreState.dataset.columnTypes,
        draftExploreState.dataset.timestampColumn ?? undefined,
      );
    }
    return null;
  }, [factTable, draftExploreState.dataset]);

  // Funnels manage their own step UI; ValueCard isn't mounted from
  // FunnelTabContent. Returning null here keeps the hook order stable in
  // case a parent ever renders it for a funnel dataset.
  if (!dataset || !value) return null;

  const displayName = name.trim();
  const removeLabel = `Remove ${displayName || "value"}`;
  const isOnlyValue = dataset.values.length === 1;

  const handleStartEdit = () => {
    setEditValue(name);
    setIsEditing(true);
  };

  const handleCommitEdit = () => {
    updateValueInDataset(index, {
      ...value,
      name: editValue.trim(),
    });
    setIsEditing(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      handleCommitEdit();
    }
    if (e.key === "Escape") {
      setEditValue(name);
      setIsEditing(false);
    }
  };

  const handleFiltersChange = (newFilters: RowFilter[]) => {
    updateValueInDataset(index, {
      ...value,
      rowFilters: factTable
        ? reconcileInlineFilterPrompts(factTable, filters, newFilters)
        : newFilters,
    });
  };

  // Metric explorations pick one unit for the whole chart (MetricTabContent),
  // so their cards only show the unit when an older config mixes them.
  let supportsUnitSelection = false;

  switch (draftExploreState.dataset.type) {
    case "fact_table":
    case "data_source":
    case "sql":
      supportsUnitSelection =
        draftExploreState.dataset.values[index].valueType === "unit_count";
      break;
    case "population":
      supportsUnitSelection = true;
      break;
    case "metric":
    case "funnel":
    case "journey":
      break;
  }

  return (
    <Box
      style={{
        border: "1px solid var(--gray-a3)",
        borderRadius: "var(--radius-3)",
        padding: "var(--space-3)",
        backgroundColor: "var(--color-panel-translucent)",
      }}
    >
      <Flex justify="between" align="center">
        <Flex
          align="center"
          gap="2"
          className={styles.titleGroup}
          style={{ minWidth: 0, flex: 1 }}
        >
          {isEditing ? (
            <TextField.Root
              size="1"
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onBlur={handleCommitEdit}
              onKeyDown={handleKeyDown}
              placeholder={`Value ${index + 1}`}
              autoFocus
              style={{ flex: 1, minWidth: 0 }}
            />
          ) : (
            <>
              <Box style={{ flex: 1, minWidth: 0, overflow: "hidden" }}>
                <Text
                  weight="medium"
                  truncate
                  as="div"
                  whiteSpace="nowrap"
                  title={displayName}
                >
                  {displayName}
                </Text>
              </Box>
              <Button
                className={styles.editBtn}
                variant="ghost"
                size="sm"
                onClick={handleStartEdit}
                title="Edit name"
              >
                <PiPencilSimple size={14} />
              </Button>
            </>
          )}
        </Flex>
        <Flex align="center" style={{ flexShrink: 0 }}>
          {readOnlyUnit && (
            <Tooltip content="Identifier type">
              <Flex align="center" gap="1" mr="2">
                <PiUserFill size={12} />
                <Text size="sm" color="text-low">
                  {readOnlyUnit}
                </Text>
              </Flex>
            </Tooltip>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setIsCollapsed((prev) => !prev)}
            title={isCollapsed ? "Expand" : "Collapse"}
          >
            {isCollapsed ? <PiCaretDown size={14} /> : <PiCaretUp size={14} />}
          </Button>
          {
            <Tooltip
              content={
                isOnlyValue ? "At least one value is required" : removeLabel
              }
            >
              {/* aria-disabled, unlike disabled, keeps focus and hover for the
                  tooltip; data-disabled gives it Radix's disabled look */}
              <Button
                variant="ghost"
                aria-disabled={isOnlyValue || undefined}
                data-disabled={isOnlyValue || undefined}
                size="sm"
                onClick={
                  isOnlyValue ? undefined : () => deleteValueFromDataset(index)
                }
                aria-label={removeLabel}
                // Bootstrap's pointer cursor outranks Radix's [data-disabled] one
                style={isOnlyValue ? { cursor: "not-allowed" } : undefined}
              >
                <PiX size={14} />
              </Button>
            </Tooltip>
          }
        </Flex>
      </Flex>
      <Collapse open={!isCollapsed} duration={100}>
        <Box mt="2">
          {children}
          {columnSource && (
            <Box mt="2">
              <ExplorerRowFilterInput
                columnSource={columnSource}
                value={filters}
                setValue={handleFiltersChange}
              >
                {factTable && supportsUnitSelection && (
                  <DropdownMenu
                    open={unitDropdownOpen}
                    onOpenChange={setUnitDropdownOpen}
                    trigger={
                      <Button size="sm" variant="ghost" icon={<PiUserFill />}>
                        {dataset.values[index].unit ?? "Select unit..."}
                      </Button>
                    }
                  >
                    {factTable.userIdTypes.map((t) => (
                      <DropdownMenuItem
                        key={t}
                        onClick={() => {
                          updateValueInDataset(index, {
                            ...dataset.values[index],
                            unit: t || null,
                          });
                          setUnitDropdownOpen(false);
                        }}
                      >
                        <Text>{t}</Text>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenu>
                )}
                {filterActions}
              </ExplorerRowFilterInput>
            </Box>
          )}
        </Box>
      </Collapse>
    </Box>
  );
}
