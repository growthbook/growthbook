import { ReactNode, useState } from "react";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import { RowFilter } from "shared/types/fact-table";
import { PiX } from "react-icons/pi";
import SelectField from "@/components/Forms/SelectField";
import {
  getRowFilterColumnChange,
  getRowFilterColumnOptions,
  getRowFilterInputState,
  getRowFilterOperatorChange,
  getRowFilterSelectOptions,
  getRowFilterSelectValue,
  type FilterColumnSource,
} from "./rowFilterUtils";
import { RowFilterValueInput } from "./RowFilterValueInput";

export function RowFilterFields({
  filter,
  columnSource,
  autoFocus,
  dateInputWidth,
  onUpdate,
  children,
}: {
  filter: RowFilter;
  columnSource: FilterColumnSource;
  autoFocus?: boolean;
  dateInputWidth?: number;
  onUpdate: (updates: Partial<RowFilter>, commit?: boolean) => void;
  children: (fields: {
    columnSelect: ReactNode;
    operatorSelect: ReactNode;
    valueInput: ReactNode;
    isSqlExpr: boolean;
  }) => ReactNode;
}) {
  const [typedText, setTypedText] = useState("");
  const columnOptions = getRowFilterColumnOptions(
    columnSource,
    filter,
    typedText,
  );
  const firstSelectOptions = getRowFilterSelectOptions({
    columnOptions,
    savedFilters: columnSource.savedFilters,
    savedFiltersLabel: columnSource.savedFiltersLabel,
    selectedSavedFilterId:
      filter.operator === "saved_filter" ? filter.values?.[0] : undefined,
  });

  const { datatype, topValues } = columnSource.getColumnInfo(filter.column);
  const state = getRowFilterInputState({
    operator: filter.operator,
    values: filter.values,
    datatype,
    topValues,
  });

  const isSqlExpr = filter.operator === "sql_expr";
  const firstSelectCompleted = !state.operatorInputRequired || !!filter.column;

  const columnSelect = isSqlExpr ? null : (
    <SelectField
      size="md"
      aria-label="Filter column"
      value={getRowFilterSelectValue(filter)}
      onChange={(v) =>
        onUpdate(
          getRowFilterColumnChange(
            v,
            filter,
            columnSource.getColumnInfo(v).datatype,
          ),
        )
      }
      options={firstSelectOptions}
      onInputChange={setTypedText}
      autoFocus={autoFocus}
      sort={false}
      placeholder="Filter by..."
      required
    />
  );

  const operatorSelect = state.operatorInputRequired &&
    firstSelectCompleted && (
      <SelectField
        size="md"
        aria-label="Filter operator"
        value={state.displayOperator}
        onChange={(v: RowFilter["operator"]) =>
          onUpdate(getRowFilterOperatorChange(v, filter, state.isDateColumn))
        }
        options={state.operatorOptions}
        sort={false}
        isSearchable={false}
        required
      />
    );

  const valueInput = state.valueInputRequired && firstSelectCompleted && (
    <RowFilterValueInput
      state={state}
      operator={filter.operator}
      values={filter.values}
      onChange={(values, commit) => onUpdate({ values }, commit)}
      autoFocus={autoFocus}
      dateInputWidth={dateInputWidth}
    />
  );

  return (
    <>
      {children({
        columnSelect,
        operatorSelect,
        valueInput,
        isSqlExpr,
      })}
    </>
  );
}

export function RowFilterEditorRows({
  value,
  setValue,
  columnSource,
  dateInputWidth,
}: {
  value: RowFilter[];
  setValue: (value: RowFilter[]) => void;
  columnSource: FilterColumnSource;
  dateInputWidth?: number;
}) {
  const [rowDeleted, setRowDeleted] = useState(false);

  return (
    <>
      {value.map((filter, i) => {
        const updateRowFilter = (updates: Partial<RowFilter>) => {
          const newFilters = [...value];
          newFilters[i] = { ...filter, ...updates };
          setValue(newFilters);
        };
        const autoFocus = i === value.length - 1;

        return (
          <Flex
            direction="row"
            gap="2"
            key={`${rowDeleted}-${i}`}
            // A field's hint grows it downward, leaving the row in place
            align="start"
          >
            {i > 0 && (
              <Flex align="center" height="32px">
                AND
              </Flex>
            )}
            <RowFilterFields
              filter={filter}
              columnSource={columnSource}
              autoFocus={autoFocus}
              dateInputWidth={dateInputWidth}
              onUpdate={updateRowFilter}
            >
              {({ columnSelect, operatorSelect, valueInput }) => (
                // Selects keep their text; short of room, the value wraps
                <Flex gap="2" wrap="wrap" flexGrow="1" minWidth="0">
                  {columnSelect && <Box flexShrink="0">{columnSelect}</Box>}
                  {operatorSelect && <Box flexShrink="0">{operatorSelect}</Box>}
                  {valueInput && (
                    <Box flexGrow="1" flexBasis="160px" minWidth="0">
                      {valueInput}
                    </Box>
                  )}
                </Flex>
              )}
            </RowFilterFields>
            <Flex align="center" height="32px">
              <IconButton
                variant="ghost"
                color="gray"
                aria-label="Remove filter"
                title="Remove filter"
                ml="1"
                onClick={(e) => {
                  e.preventDefault();
                  const newFilters = [...value];
                  newFilters.splice(i, 1);
                  setValue(newFilters);
                  setRowDeleted(!rowDeleted);
                }}
              >
                <PiX />
              </IconButton>
            </Flex>
          </Flex>
        );
      })}
    </>
  );
}
