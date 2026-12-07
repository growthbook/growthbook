import { ComponentProps, Fragment, useEffect, useRef, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiPlus } from "react-icons/pi";
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import {
  ConversionWindow,
  FunnelSettings,
  FunnelStep,
  RowFilter,
} from "shared/types/fact-table";
import { reconcileInlineFilterPrompts } from "shared/experiments";
import { MAX_FUNNEL_STEPS } from "shared/funnels";
import { isProjectListValidForProject } from "shared/util";
import { useDefinitions } from "@/services/DefinitionsContext";
import useFullFactTable from "@/hooks/useFullFactTable";
import { getInitialInlineFilters } from "@/services/metrics";
import SelectField from "@/components/Forms/SelectField";
import Field from "@/components/Forms/Field";
import Checkbox from "@/ui/Checkbox";
import Switch from "@/ui/Switch";
import Button from "@/ui/Button";
import Avatar from "@/ui/Avatar";
import Frame from "@/ui/Frame";
import TextField from "@/ui/TextField";
import { Select, SelectItem } from "@/ui/Select";
import {
  RowFilterInput,
  SampleRowsButton,
} from "@/components/FactTables/RowFilterInput";
import { OfficialBadge } from "@/components/Metrics/MetricName";
import useSortableItem from "@/hooks/useSortableItem";
import Text from "@/ui/Text";
import AdvancedSection from "@/components/AdvancedSection";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import RowFilterRow from "@/components/FactTables/MetricEditor/RowFilterRow";
import { useUnsavedChanges } from "@/components/FactTables/MetricEditor/metricChanges";
import {
  HALF_WIDTH,
  PART_CARD_INSET,
  PartCard,
  TIME_UNITS,
  WIDE_FIELD_WIDTH,
} from "@/components/FactTables/MetricEditor/cardLayout";
import {
  conversionWindowEnd,
  FunnelStepGap,
  FunnelStepTitle,
} from "@/components/FactTables/MetricEditor/funnelStepParts";
import FunnelStepActionsMenu from "./FunnelStepActionsMenu";
import FunnelStepDragHandle from "./FunnelStepDragHandle";
import {
  insertFunnelStep,
  moveFunnelStep,
  renumberStepNames,
  updateFunnelSteps,
} from "./funnelStepUpdates";
import styles from "./FunnelStepsInput.module.scss";

type FunnelStepInputProps = {
  sortableId: string;
  insertStep: (atIndex: number) => void;
  canAddStep: boolean;
  canDelete: boolean;
  step: FunnelStep;
  index: number;
  factTableOptions: { label: string; value: string }[];
  disableFactTableSelector: boolean;
  inheritTable: boolean;
  setInheritTable: (inherit: boolean) => void;
  updateStep: (index: number, updates: Partial<FunnelStep>) => void;
  removeStep: (index: number) => void;
  // One for every step: wanting a step's window or skip means wanting them all.
  advancedOpen: boolean;
  setAdvancedOpen: (open: boolean) => void;
};

function conversionWindowUpdate(
  step: FunnelStep,
  update: Partial<ConversionWindow> | null,
): Partial<FunnelStep> {
  if (update === null) return { conversionWindow: null };
  return {
    conversionWindow: {
      unit: update.unit ?? step.conversionWindow?.unit ?? "days",
      value: update.value ?? step.conversionWindow?.value ?? 1,
    },
  };
}

// Picking a table resets the step's filters to that table's inline prompts.
function StepFactTableSelect({
  step,
  index,
  factTableOptions,
  disabled,
  updateStep,
  ...selectProps
}: Pick<
  FunnelStepInputProps,
  "step" | "index" | "factTableOptions" | "updateStep"
> &
  Pick<
    ComponentProps<typeof Select>,
    "label" | "aria-label" | "size" | "mb"
  > & {
    disabled: boolean;
  }) {
  const { getFactTableById } = useDefinitions();
  return (
    <Select
      {...selectProps}
      disabled={disabled}
      value={step.factTableId}
      placeholder="Select a fact table"
      setValue={(factTableId) => {
        const newFactTable = getFactTableById(factTableId);
        if (!newFactTable) return;
        updateStep(index, {
          factTableId,
          rowFilters: getInitialInlineFilters(newFactTable, []),
        });
      }}
    >
      {factTableOptions.map(({ value: id, label }) => (
        <SelectItem key={id} value={id}>
          {label}
          <OfficialBadge
            managedBy={getFactTableById(id)?.managedBy}
            type="fact table"
            usePortal
          />
        </SelectItem>
      ))}
    </Select>
  );
}

function FunnelStepInput({
  step,
  index,
  factTableOptions,
  disableFactTableSelector,
  inheritTable,
  setInheritTable,
  updateStep,
  removeStep,
  insertStep,
  canAddStep,
  canDelete,
  sortableId,
}: FunnelStepInputProps) {
  const { factTable: fullFactTable } = useFullFactTable(step.factTableId);
  const { setNodeRef, style, handle } = useSortableItem(sortableId);
  // Step 1 is pinned: it's the metric's primary fact table.
  const pinned = index === 0;

  const setRowFilters = (rowFilters: RowFilter[]) => {
    updateStep(index, {
      rowFilters: fullFactTable
        ? reconcileInlineFilterPrompts(
            fullFactTable,
            step.rowFilters || [],
            rowFilters,
          )
        : rowFilters,
    });
  };

  const setConversionWindow = (update: Partial<ConversionWindow> | null) =>
    updateStep(index, conversionWindowUpdate(step, update));

  return (
    <Box
      ref={pinned ? undefined : setNodeRef}
      style={pinned ? undefined : style}
    >
      <Frame
        mb="0"
        px="3"
        py="0"
        pt="3"
        style={{ backgroundColor: "var(--gray-a2)" }}
      >
        <Flex justify="between" align="center" gap="3" mb="3">
          <Flex align="center" gap="2" minWidth="0" flexGrow="1">
            <FunnelStepDragHandle
              handleProps={pinned ? undefined : handle}
              label={step.name || `step ${index + 1}`}
            />
            <Avatar size="sm">{index + 1}</Avatar>
            <TextField
              aria-label={`Step ${index + 1} name`}
              placeholder={`Step ${index + 1}`}
              value={step.name}
              onChange={(e) => updateStep(index, { name: e.target.value })}
              required
              className={styles.stepName}
              containerClassName={styles.stepNameContainer}
            />
          </Flex>
          <Flex align="center" gap="3" flexShrink="0">
            {fullFactTable && (
              <SampleRowsButton
                factTable={fullFactTable}
                value={step.rowFilters || []}
                setValue={setRowFilters}
              />
            )}
            <FunnelStepActionsMenu
              rowFilters={step.rowFilters || []}
              canInsertAbove={canAddStep && !pinned}
              canInsertBelow={canAddStep}
              canDelete={canDelete}
              onInsertAbove={() => insertStep(index)}
              onInsertBelow={() => insertStep(index + 1)}
              onDelete={() => removeStep(index)}
            />
          </Flex>
        </Flex>

        <Flex>
          <Box width="100%">
            {index > 0 && (
              <Box mb="3">
                <Switch
                  label="Keep fact table from previous step"
                  value={inheritTable}
                  onChange={setInheritTable}
                />
              </Box>
            )}
            {!inheritTable && (
              <StepFactTableSelect
                label="Fact table"
                size="sm"
                mb="3"
                step={step}
                index={index}
                factTableOptions={factTableOptions}
                disabled={disableFactTableSelector}
                updateStep={updateStep}
              />
            )}
          </Box>
        </Flex>

        {step.factTableId && (
          <>
            {fullFactTable && (
              <Box mb="3">
                <RowFilterInput
                  hideSampleRows
                  factTable={fullFactTable}
                  value={step.rowFilters || []}
                  setValue={setRowFilters}
                />
              </Box>
            )}

            <details className={styles.behavior}>
              <summary>Step behavior</summary>
              <Box mt="3" mb="3">
                <Checkbox
                  label="Optional step"
                  description="Users can skip this step without breaking the funnel."
                  value={step.optional}
                  setValue={(v) => updateStep(index, { optional: v === true })}
                />
              </Box>

              <Box mb="3">
                <Switch
                  label="Conversion window"
                  description={
                    step.conversionWindow
                      ? index === 0
                        ? "Maximum time after exposure to reach this step."
                        : "Must occur within this time of the nearest required prior step."
                      : undefined
                  }
                  value={!!step.conversionWindow}
                  onChange={(checked) =>
                    setConversionWindow(
                      checked ? { value: 1, unit: "days" } : null,
                    )
                  }
                />
                {/* pl matches the switch width + gap (28px + 8px) so the
                fields align with the description text above. */}
                {step.conversionWindow && (
                  <Flex align="center" gap="2" mt="2" pl="36px">
                    <Field
                      size="md"
                      aria-label="Conversion window length"
                      type="number"
                      min={1}
                      value={step.conversionWindow.value}
                      onChange={(e) =>
                        setConversionWindow({
                          value: Math.max(
                            1,
                            Number(e.currentTarget.value) || 1,
                          ),
                        })
                      }
                      containerStyle={{ marginBottom: 0, width: 80 }}
                    />
                    <SelectField
                      size="md"
                      aria-label="Conversion window unit"
                      value={step.conversionWindow.unit}
                      options={TIME_UNITS.map((u) => ({
                        label: u,
                        value: u,
                      }))}
                      onChange={(unit) =>
                        setConversionWindow({
                          unit: unit as ConversionWindow["unit"],
                        })
                      }
                    />
                  </Flex>
                )}
              </Box>
            </details>
          </>
        )}
      </Frame>
    </Box>
  );
}

// The metric page's layout: labelled rows under the step's title.
function FunnelStepRowsInput({
  step,
  index,
  factTableOptions,
  disableFactTableSelector,
  inheritTable,
  setInheritTable,
  updateStep,
  removeStep,
  insertStep,
  canAddStep,
  canDelete,
  sortableId,
  advancedOpen,
  setAdvancedOpen,
}: FunnelStepInputProps) {
  const { factTable: fullFactTable } = useFullFactTable(step.factTableId);
  const { setNodeRef, style, handle } = useSortableItem(sortableId);
  const pinned = index === 0;
  const setConversionWindow = (update: Partial<ConversionWindow> | null) =>
    updateStep(index, conversionWindowUpdate(step, update));
  const changed = useUnsavedChanges();
  const path = `funnelSettings.steps.${index}`;

  const factTableSelect = (
    <Box width={WIDE_FIELD_WIDTH}>
      <StepFactTableSelect
        aria-label="Fact table"
        step={step}
        index={index}
        factTableOptions={factTableOptions}
        disabled={disableFactTableSelector}
        updateStep={updateStep}
      />
    </Box>
  );

  return (
    <Box
      ref={pinned ? undefined : setNodeRef}
      style={pinned ? undefined : style}
    >
      <PartCard
        label={index === 0 ? "Steps" : null}
        title={
          <FunnelStepTitle
            index={index}
            before={
              pinned ? undefined : (
                // Hangs in the card's padding, so every number lines up.
                <Box ml="-20px" mr="-2px">
                  <FunnelStepDragHandle
                    handleProps={handle}
                    label={step.name || `step ${index + 1}`}
                  />
                </Box>
              )
            }
            name={
              <TextField
                aria-label={`Step ${index + 1} name`}
                placeholder={`Step ${index + 1}`}
                value={step.name}
                onChange={(e) => updateStep(index, { name: e.target.value })}
                required
                className={styles.stepName}
                containerClassName={styles.stepNameContainer}
              />
            }
          />
        }
        actions={
          <FunnelStepActionsMenu
            rowFilters={step.rowFilters || []}
            canInsertAbove={canAddStep && !pinned}
            canInsertBelow={canAddStep}
            canDelete={canDelete}
            onInsertAbove={() => insertStep(index)}
            onInsertBelow={() => insertStep(index + 1)}
            onDelete={() => removeStep(index)}
            menuVariant="soft"
          />
        }
      >
        {index > 0 ? (
          <SetupFieldRow
            label="Fact table"
            content="text"
            changed={changed(`${path}.factTableId`)}
          >
            <Flex direction="column" gap="2" align="start">
              <Checkbox
                label="Same as previous step"
                weight="regular"
                value={inheritTable}
                setValue={(v) => setInheritTable(v === true)}
              />
              {!inheritTable && factTableSelect}
            </Flex>
          </SetupFieldRow>
        ) : (
          <SetupFieldRow
            label="Fact table"
            labelAlign="center"
            changed={changed(`${path}.factTableId`)}
          >
            {factTableSelect}
          </SetupFieldRow>
        )}
        {step.factTableId ? (
          <>
            <RowFilterRow
              value={step.rowFilters || []}
              onChange={(rowFilters) => updateStep(index, { rowFilters })}
              factTable={fullFactTable}
              canEdit
              changed={changed(`${path}.rowFilters`)}
            />
            <Box mt="-1" mb="2">
              <AdvancedSection
                open={advancedOpen}
                setOpen={setAdvancedOpen}
                size="sm"
              >
                <SetupFieldRow
                  label="Conversion window"
                  content="field"
                  changed={changed(`${path}.conversionWindow`)}
                >
                  <Flex direction="column" gap="2" align="start">
                    <Box width={WIDE_FIELD_WIDTH}>
                      <Select
                        aria-label="Conversion window"
                        value={step.conversionWindow ? "limit" : "none"}
                        setValue={(v) =>
                          setConversionWindow(v === "none" ? null : {})
                        }
                      >
                        <SelectItem value="none">None</SelectItem>
                        <SelectItem value="limit">Time limit</SelectItem>
                      </Select>
                    </Box>
                    {step.conversionWindow ? (
                      <Flex align="center" gap="3" wrap="wrap">
                        <Text>Within</Text>
                        <Box width={HALF_WIDTH}>
                          <TextField
                            aria-label="Conversion window length"
                            type="number"
                            min={1}
                            value={step.conversionWindow.value}
                            onChange={(e) =>
                              setConversionWindow({
                                value: Math.max(
                                  1,
                                  Number(e.currentTarget.value) || 1,
                                ),
                              })
                            }
                          />
                        </Box>
                        <Box width={HALF_WIDTH}>
                          <Select
                            aria-label="Conversion window unit"
                            value={step.conversionWindow.unit}
                            setValue={(unit) =>
                              setConversionWindow({
                                unit: unit as ConversionWindow["unit"],
                              })
                            }
                          >
                            {TIME_UNITS.map((unit) => (
                              <SelectItem key={unit} value={unit}>
                                {unit}
                              </SelectItem>
                            ))}
                          </Select>
                        </Box>
                        <Text>{conversionWindowEnd(index)}</Text>
                      </Flex>
                    ) : null}
                  </Flex>
                </SetupFieldRow>
                <SetupFieldRow
                  label="Optional"
                  content="text"
                  changed={changed(`${path}.optional`)}
                >
                  <Checkbox
                    label="Users can skip this step without breaking the funnel"
                    weight="regular"
                    value={step.optional}
                    setValue={(v) =>
                      updateStep(index, { optional: v === true })
                    }
                  />
                </SetupFieldRow>
              </AdvancedSection>
            </Box>
          </>
        ) : null}
      </PartCard>
    </Box>
  );
}

export default function FunnelStepsInput({
  value,
  setValue,
  datasource,
  project,
  initialFactTable,
  allowChangingDatasource = false,
  layout = "frames",
}: {
  value: FunnelSettings;
  setValue: (v: FunnelSettings) => void;
  datasource: string;
  project?: string;
  initialFactTable?: string;
  allowChangingDatasource?: boolean;
  // `rows` for the metric page; `frames` for modals.
  layout?: "frames" | "rows";
}) {
  const StepInput = layout === "rows" ? FunnelStepRowsInput : FunnelStepInput;
  // Open where a step already uses them.
  const [advancedOpen, setAdvancedOpen] = useState(() =>
    value.steps.some((step) => step.optional || !!step.conversionWindow),
  );
  const { factTables, getFactTableById, getDatasourceById } = useDefinitions();
  const overriddenTables = useRef(
    new Set(
      value.steps.flatMap((step, index) =>
        index > 0 &&
        step.factTableId &&
        step.factTableId !== value.steps[index - 1]?.factTableId
          ? [index]
          : [],
      ),
    ),
  );

  // Stable drag-and-drop ids, aligned with `value.steps`.
  const stepIds = useRef<string[]>([]);
  const nextStepId = useRef(0);
  while (stepIds.current.length < value.steps.length) {
    stepIds.current.push(`funnel-step-${nextStepId.current++}`);
  }
  stepIds.current.length = value.steps.length;

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const initializedFilterTables = useRef<string[]>([]);
  useEffect(() => {
    let changed = false;
    const steps = value.steps.map((step, index) => {
      const table = getFactTableById(step.factTableId);
      if (!table || initializedFilterTables.current[index] === table.id)
        return step;
      initializedFilterTables.current[index] = table.id;
      const rowFilters = getInitialInlineFilters(table, step.rowFilters);
      if (rowFilters.length === (step.rowFilters?.length ?? 0)) return step;
      changed = true;
      return { ...step, rowFilters };
    });
    if (changed) setValue({ ...value, steps });
  }, [value, getFactTableById, setValue]);

  // Only callers that synchronize datasource from steps can choose across sources.
  const committedFactTable = value.steps
    .map((s) => getFactTableById(s.factTableId))
    .find((ft) => !!ft);
  const hasCommitted = !!committedFactTable;
  const effectiveDatasource = allowChangingDatasource
    ? (committedFactTable?.datasource ?? datasource)
    : datasource;

  // Clear steps whose fact table no longer belongs to the metric's data source.
  useEffect(() => {
    if (!hasCommitted) return;
    const isStale = (step: FunnelStep) => {
      const factTable = getFactTableById(step.factTableId);
      return !!factTable && factTable.datasource !== effectiveDatasource;
    };
    if (!value.steps.some(isStale)) return;

    setValue({
      ...value,
      steps: value.steps.map((step) =>
        isStale(step) ? { ...step, factTableId: "", rowFilters: [] } : step,
      ),
    });
  }, [effectiveDatasource, hasCommitted, getFactTableById, setValue, value]);

  const factTableOptions = factTables
    .filter(
      (t) =>
        (allowChangingDatasource && !hasCommitted) ||
        t.datasource === effectiveDatasource,
    )
    .filter((t) => isProjectListValidForProject(t.projects, project))
    .map((t) => ({
      label:
        allowChangingDatasource && !hasCommitted
          ? `${t.name} (${getDatasourceById(t.datasource)?.name || t.datasource})`
          : t.name,
      value: t.id,
    }));

  const initialFilters = (id: string) => {
    const table = getFactTableById(id);
    return table ? getInitialInlineFilters(table) : [];
  };

  const updateStep = (index: number, updates: Partial<FunnelStep>) => {
    const result = updateFunnelSteps(
      value.steps,
      index,
      updates,
      overriddenTables.current,
      initialFilters,
    );
    overriddenTables.current = result.overriddenTables;
    setValue({ ...value, steps: result.steps });
  };

  const removeStep = (index: number) => {
    overriddenTables.current = new Set(
      [...overriddenTables.current]
        .filter((i) => i !== index)
        .map((i) => (i > index ? i - 1 : i)),
    );
    overriddenTables.current.delete(0);
    stepIds.current.splice(index, 1);
    initializedFilterTables.current.splice(index, 1);
    const steps = renumberStepNames(value.steps.filter((_, i) => i !== index));
    setValue({
      ...value,
      steps: updateFunnelSteps(
        steps,
        0,
        {},
        overriddenTables.current,
        initialFilters,
      ).steps,
    });
  };

  const moveStep = (from: number, to: number) => {
    const result = moveFunnelStep(
      value.steps,
      from,
      to,
      overriddenTables.current,
    );
    if (!result) return;
    overriddenTables.current = result.overriddenTables;
    stepIds.current = arrayMove(stepIds.current, from, to);
    initializedFilterTables.current = arrayMove(
      initializedFilterTables.current,
      from,
      to,
    );
    setValue({ ...value, steps: result.steps });
  };

  const insertStep = (atIndex: number) => {
    const previousFactTableId =
      value.steps[atIndex - 1]?.factTableId || initialFactTable || "";
    const previousFactTable = getFactTableById(previousFactTableId);
    const result = insertFunnelStep(
      value.steps,
      atIndex,
      {
        name: `Step ${atIndex + 1}`,
        factTableId: previousFactTableId,
        rowFilters: previousFactTable
          ? getInitialInlineFilters(previousFactTable)
          : [],
        optional: false,
      },
      overriddenTables.current,
    );
    overriddenTables.current = result.overriddenTables;
    stepIds.current.splice(atIndex, 0, `funnel-step-${nextStepId.current++}`);
    initializedFilterTables.current.splice(atIndex, 0, previousFactTableId);
    setValue({ ...value, steps: result.steps });
  };

  return (
    <Flex direction="column" gap={layout === "rows" ? "0" : "3"}>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={({ active, over }) => {
          if (!over) return;
          moveStep(
            stepIds.current.indexOf(String(active.id)),
            stepIds.current.indexOf(String(over.id)),
          );
        }}
      >
        <SortableContext
          items={stepIds.current.slice(1)}
          strategy={verticalListSortingStrategy}
        >
          {value.steps.map((step, i) => (
            <Fragment key={stepIds.current[i]}>
              {layout === "rows" && i > 0 && <FunnelStepGap />}
              <StepInput
                sortableId={stepIds.current[i]}
                step={step}
                index={i}
                factTableOptions={factTableOptions}
                disableFactTableSelector={i === 0 && !!initialFactTable}
                inheritTable={i > 0 && !overriddenTables.current.has(i)}
                setInheritTable={(inherit) => {
                  if (inherit) overriddenTables.current.delete(i);
                  else overriddenTables.current.add(i);
                  updateStep(i, {});
                }}
                updateStep={updateStep}
                removeStep={removeStep}
                insertStep={insertStep}
                advancedOpen={advancedOpen}
                setAdvancedOpen={setAdvancedOpen}
                canAddStep={value.steps.length < MAX_FUNNEL_STEPS}
                // Anchored step 1 can't go: the next step would get its lock.
                canDelete={
                  value.steps.length > 1 && !(i === 0 && !!initialFactTable)
                }
              />
            </Fragment>
          ))}
        </SortableContext>
      </DndContext>

      <Box
        py={layout === "rows" ? "3" : "0"}
        style={layout === "rows" ? { paddingLeft: PART_CARD_INSET } : undefined}
      >
        <Button
          variant="ghost"
          disabled={value.steps.length >= MAX_FUNNEL_STEPS}
          onClick={() => insertStep(value.steps.length)}
        >
          <PiPlus /> Add a step
        </Button>
      </Box>
    </Flex>
  );
}
