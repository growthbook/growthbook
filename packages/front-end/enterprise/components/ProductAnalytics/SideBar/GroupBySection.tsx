import { Box, Flex } from "@radix-ui/themes";
import { PiCaretDown, PiCaretRight, PiPlus, PiX } from "react-icons/pi";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ProductAnalyticsDimension,
  ProductAnalyticsDynamicDimension,
  ProductAnalyticsStaticDimension,
} from "shared/validators";
import { isSavedExplorationPopulation } from "shared/validators";
import { configHasPopulation } from "shared/enterprise";
import {
  getSinglePopulationStep,
  isExperimentExposurePopulationStep,
} from "shared/populations";
import { usePopulations } from "@/hooks/usePopulations";
import { usePopulationExperiment } from "@/hooks/usePopulationExperiments";
import VariationLabel from "@/ui/VariationLabel";
import Button from "@/ui/Button";
import Collapse from "@/ui/Collapse";
import {
  getMaxDimensions,
  getColumnTopValues,
} from "@/enterprise/components/ProductAnalytics/util";
import { useExplorerContext } from "@/enterprise/components/ProductAnalytics/ExplorerContext";
import { useDefinitions } from "@/services/DefinitionsContext";
import Text from "@/ui/Text";
import Callout from "@/ui/Callout";
import Link from "@/ui/Link";
import Tooltip from "@/ui/Tooltip";
import SelectField from "@/components/Forms/SelectField";
import Field from "@/components/Forms/Field";
import MultiSelectField from "@/ui/MultiSelectField";
import styles from "./GroupBySection.module.scss";

const VARIATION_DIMENSION_OPTIONS = [
  { label: "Experiment variation", value: "experimentVariation" },
];
const DEFAULT_MAX_VALUES = 5;
const MAX_PINNED_DIMENSION_VALUES = 20;

type GroupByDimension =
  | ProductAnalyticsDynamicDimension
  | ProductAnalyticsStaticDimension;

function isGroupByDimension(
  dim: ProductAnalyticsDimension,
): dim is GroupByDimension {
  return dim.dimensionType === "dynamic" || dim.dimensionType === "static";
}

// Explicit choice, not inferred from pinned values — one input shows at a
// time, and it scales to future dimension types.
const BREAKDOWN_TYPE_OPTIONS: { label: string; value: "dynamic" | "static" }[] =
  [
    { label: "Top values", value: "dynamic" },
    { label: "Pinned values", value: "static" },
  ];

// Shifts keys above `removedIndex` down by one and drops it, so index-keyed
// maps stay aligned after a splice-out instead of losing other dimensions' state.
function reindexAfterRemoval<T>(
  record: Record<number, T>,
  removedIndex: number,
): Record<number, T> {
  const next: Record<number, T> = {};
  Object.entries(record).forEach(([key, value]) => {
    const idx = Number(key);
    if (idx === removedIndex) return;
    next[idx > removedIndex ? idx - 1 : idx] = value;
  });
  return next;
}

export default function GroupBySection() {
  const {
    draftExploreState,
    setDraftExploreState,
    commonColumns,
    getFullFactTableById,
  } = useExplorerContext();
  const { getFactMetricById } = useDefinitions();
  const hasPopulation = configHasPopulation(draftExploreState);
  const population =
    draftExploreState.type === "metric"
      ? draftExploreState.dataset.population
      : undefined;
  const savedPopulationId =
    population && isSavedExplorationPopulation(population)
      ? population.populationId
      : null;
  const {
    populations,
    loading: populationsLoading,
    error: populationsError,
  } = usePopulations(undefined, {
    enabled: savedPopulationId !== null,
  });
  const savedPopulation = populations.find((p) => p.id === savedPopulationId);
  const savedStep = savedPopulation
    ? getSinglePopulationStep(savedPopulation)
    : null;
  const experimentSource = !population
    ? null
    : !isSavedExplorationPopulation(population)
      ? (population.steps[0]?.source ?? null)
      : savedStep && isExperimentExposurePopulationStep(savedStep)
        ? savedStep.source
        : null;
  // Members of an experiment population each have one variation, so the
  // chart can be split by it.
  const canGroupByVariation = experimentSource !== null;
  const hasVariationDimension = draftExploreState.dimensions.some(
    (d) => d.dimensionType === "experimentVariation",
  );
  const {
    experiment: populationExperiment,
    loading: experimentLoading,
    missing: experimentMissing,
    failed: experimentFailed,
    retry: retryExperiment,
  } = usePopulationExperiment(
    experimentSource?.experimentId ?? "",
    hasVariationDimension,
  );
  const variationsUnavailableReason =
    populationsLoading || experimentLoading
      ? "Loading..."
      : savedPopulationId === null && !experimentSource?.experimentId
        ? "Select an experiment first"
        : experimentMissing || !experimentSource
          ? "The experiment's variations aren't available"
          : null;
  const populationVariationIds = experimentSource?.variationIds ?? null;
  const variationOptions = (populationExperiment?.variations ?? []).filter(
    (v) =>
      populationVariationIds === null || populationVariationIds.includes(v.id),
  );
  const handleShownVariationsChange = (index: number, ids: string[]) => {
    // Kept in the experiment's order, whatever order they were picked.
    const ordered = variationOptions
      .map((v) => v.id)
      .filter((id) => ids.includes(id));
    setDraftExploreState((prev) => ({
      ...prev,
      dimensions: prev.dimensions.map((d, i) =>
        i === index && d.dimensionType === "experimentVariation"
          ? {
              dimensionType: "experimentVariation",
              ...(ordered.length ? { variationIds: ordered } : {}),
            }
          : d,
      ),
    }));
  };
  const defaultMaxValues =
    draftExploreState.type === "journey" ? 3 : DEFAULT_MAX_VALUES;
  const [advancedSettingsOpen, setAdvancedSettingsOpen] = useState(
    Array(draftExploreState.dimensions.length).fill(false),
  );
  const [localMaxValues, setLocalMaxValues] = useState<
    Record<number, string | null>
  >({});
  const latestMaxValuesRef = useRef<Record<number, string>>({});
  const skipBlurCommitRef = useRef(false);

  // Tracks the length these maps were last synced to; Add/Remove update it
  // directly. A mismatch means something outside those handlers reshaped
  // `dimensions` (e.g. changeChartType) — full reset only then.
  const expectedDimensionsLengthRef = useRef(
    draftExploreState.dimensions.length,
  );
  useEffect(() => {
    if (
      draftExploreState.dimensions.length !==
      expectedDimensionsLengthRef.current
    ) {
      setLocalMaxValues({});
      latestMaxValuesRef.current = {};
      expectedDimensionsLengthRef.current = draftExploreState.dimensions.length;
    }
  }, [draftExploreState.dimensions.length]);

  // handleAdd/RemoveDimension already keep this in sync for their own
  // changes. A mismatch means something else reshaped `dimensions` (e.g.
  // changeChartType) — resync then, not on every ordinary Add/Remove.
  useEffect(() => {
    if (advancedSettingsOpen.length !== draftExploreState.dimensions.length) {
      setAdvancedSettingsOpen(
        Array(draftExploreState.dimensions.length).fill(false),
      );
    }
  }, [draftExploreState.dimensions.length, advancedSettingsOpen.length]);

  const availableColumns = useMemo(() => {
    // Filter out columns already used in dimensions
    const usedColumns = new Set(
      draftExploreState.dimensions
        .map((d) => ("column" in d ? d.column : null))
        .filter(Boolean),
    );
    return commonColumns.filter((c) => !usedColumns.has(c.column));
  }, [commonColumns, draftExploreState.dimensions]);

  const getColumnOptionsForDimension = (index: number) => {
    const dim = draftExploreState.dimensions[index];
    if (!dim || !isGroupByDimension(dim)) return [];
    const usedByOthers = new Set(
      draftExploreState.dimensions
        .map((d, i) => (i !== index && "column" in d ? d.column : null))
        .filter((c): c is string => c !== null),
    );
    return commonColumns
      .filter((c) => !usedByOthers.has(c.column) || c.column === dim.column)
      .map((col) => ({ label: col.name || col.column, value: col.column }));
  };

  const handleAddDimension = () => {
    setAdvancedSettingsOpen((prev) => [...prev, false]); // New dimension defaults to collapsed
    // Appending doesn't shift existing indices — just mark this length
    // change as already accounted for.
    expectedDimensionsLengthRef.current += 1;
    setDraftExploreState((prev) => ({
      ...prev,
      dimensions: [
        ...prev.dimensions,
        {
          dimensionType: "dynamic",
          column: null,
          maxValues: defaultMaxValues,
        },
      ],
    }));
  };

  const handleAddVariationDimension = () => {
    setAdvancedSettingsOpen((prev) => [...prev, false]);
    expectedDimensionsLengthRef.current += 1;
    setDraftExploreState((prev) => ({
      ...prev,
      dimensions: [
        ...prev.dimensions,
        { dimensionType: "experimentVariation" },
      ],
    }));
  };

  const handleRemoveDimension = (index: number) => {
    setAdvancedSettingsOpen((prev) => prev.filter((_, i) => i !== index));
    // Splicing shifts later indices down by one — reindex instead of
    // resetting other dimensions' state.
    expectedDimensionsLengthRef.current -= 1;
    setLocalMaxValues((prev) => reindexAfterRemoval(prev, index));
    latestMaxValuesRef.current = reindexAfterRemoval(
      latestMaxValuesRef.current,
      index,
    );
    setDraftExploreState((prev) => ({
      ...prev,
      dimensions: prev.dimensions.filter((_, i) => i !== index),
    }));
  };

  // Keeps the breakdown type (a separate choice) but resets values/maxValues,
  // since those were scoped to the previous column.
  const handleColumnChange = (index: number, column: string) => {
    setDraftExploreState((prev) => ({
      ...prev,
      dimensions: prev.dimensions.map((d, i) => {
        if (i !== index || !isGroupByDimension(d)) return d;
        return {
          dimensionType: "dynamic",
          column,
          maxValues: defaultMaxValues,
        };
      }),
    }));
  };

  // Explicit choice via the selector below, not inferred from pinned values.
  // Switching starts the new type fresh, like a column change.
  const handleDimensionTypeChange = (
    index: number,
    dimensionType: GroupByDimension["dimensionType"],
  ) => {
    setDraftExploreState((prev) => ({
      ...prev,
      dimensions: prev.dimensions.map((d, i) => {
        if (i !== index || !isGroupByDimension(d)) return d;
        if (dimensionType === "static") {
          return {
            dimensionType: "static",
            column: d.column ?? "",
            values: [],
          };
        }
        return {
          dimensionType: "dynamic",
          column: d.column,
          maxValues: defaultMaxValues,
        };
      }),
    }));
  };

  const commitMaxValues = (index: number, value: string) => {
    const parsed = value ? parseInt(value, 10) : null;
    const isValid =
      parsed !== null && parsed >= 1 && parsed <= 20 && !isNaN(parsed);

    if (!isValid) {
      setLocalMaxValues((prev) => {
        const next = { ...prev };
        delete next[index];
        return next;
      });
      delete latestMaxValuesRef.current[index];
      return;
    }

    const dim = draftExploreState.dimensions[index];
    if (dim && dim.dimensionType === "dynamic") {
      setDraftExploreState((prev) => ({
        ...prev,
        dimensions: prev.dimensions.map((d, i) =>
          i === index && d.dimensionType === "dynamic"
            ? { ...d, maxValues: parsed }
            : d,
        ),
      }));
    }
    setLocalMaxValues((prev) => {
      const next = { ...prev };
      delete next[index];
      return next;
    });
    delete latestMaxValuesRef.current[index];
  };

  // Only edits the pinned list — switching type happens via the
  // breakdown-type selector above, not by pinning/clearing values here.
  const handleValuesChange = (index: number, values: string[]) => {
    const capped = values.slice(0, MAX_PINNED_DIMENSION_VALUES);
    setDraftExploreState((prev) => ({
      ...prev,
      dimensions: prev.dimensions.map((d, i) =>
        i === index && d.dimensionType === "static"
          ? { ...d, values: capped }
          : d,
      ),
    }));
  };

  const isBigNumber = draftExploreState.chartType === "bigNumber";
  const maxDimensions = getMaxDimensions(draftExploreState.dataset);
  const hasDateDimension = draftExploreState.dimensions.some(
    (d) => d.dimensionType === "date",
  );
  const hasRemovableDimension = draftExploreState.dimensions.some(
    (d) => isGroupByDimension(d) || d.dimensionType === "experimentVariation",
  );
  const hasMultipleValues =
    draftExploreState.dataset.type !== "funnel" &&
    draftExploreState.dataset.type !== "journey" &&
    draftExploreState.dataset.values.length > 1;
  const getAtMaxDimensionsReason = (): string | null => {
    if (maxDimensions > draftExploreState.dimensions.length) return null;
    if (hasRemovableDimension) {
      return `This chart can be grouped by at most ${maxDimensions} ${
        maxDimensions === 1 ? "dimension" : "dimensions"
      }${hasDateDimension ? ", counting date" : ""}. Remove a dimension to add another.`;
    }
    if (hasDateDimension && hasMultipleValues) {
      return "Charts over time with more than one value can't be grouped by another dimension. Remove a value or change the chart type to group.";
    }
    return hasDateDimension
      ? "This chart over time can't be grouped by another dimension. Change the chart type to group."
      : "This chart can't be grouped by another dimension.";
  };
  const atMaxDimensionsReason = getAtMaxDimensionsReason();
  const getPopulationAddDisabledReason = (): string | null => {
    if (hasVariationDimension) {
      return "Charts with an experiment population can only be grouped by date and variation.";
    }
    if (canGroupByVariation) return atMaxDimensionsReason;
    if (populationsLoading) return "Loading the Population...";
    if (populationsError && !savedPopulation) {
      return "The Population couldn't be loaded, so its group by options are unknown. Reload the page to try again.";
    }
    return "Charts with a Population can only be grouped by date.";
  };
  const getAddDisabledReason = (): string | null => {
    if (isBigNumber) return "Big Numbers can't be grouped.";
    if (hasPopulation) return getPopulationAddDisabledReason();
    if (commonColumns.length === 0) return "No group by columns are available.";
    if (atMaxDimensionsReason) return atMaxDimensionsReason;
    if (availableColumns.length === 0) {
      return "Every available column is already used in Group By.";
    }
    return null;
  };
  const addDisabledReason = getAddDisabledReason();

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
      <Flex justify="between" align="center">
        <Text weight="medium">Group By</Text>
        <Tooltip
          enabled={addDisabledReason !== null}
          content={addDisabledReason ?? ""}
        >
          {/* A disabled button can't open a tooltip or take focus itself. */}
          <Box
            as="span"
            display="inline-block"
            tabIndex={addDisabledReason !== null ? 0 : undefined}
          >
            <Button
              size="sm"
              variant="ghost"
              disabled={addDisabledReason !== null}
              onClick={
                hasPopulation ? handleAddVariationDimension : handleAddDimension
              }
            >
              <Flex align="center" gap="2">
                <PiPlus size={14} /> Add
              </Flex>
            </Button>
          </Box>
        </Tooltip>
      </Flex>
      {/* Display existing dimensions */}
      {draftExploreState.dimensions.map((dim, i) => {
        if (dim.dimensionType === "experimentVariation") {
          return (
            <Flex
              key={i}
              direction="column"
              gap="2"
              p="2"
              className={styles.dimensionCard}
            >
              <Flex direction="row" gap="2" align="center">
                <SelectField
                  size="md"
                  containerStyle={{ flex: 1, minWidth: 0 }}
                  value="experimentVariation"
                  onChange={() => undefined}
                  options={VARIATION_DIMENSION_OPTIONS}
                  sort={false}
                  aria-label="Group by"
                />
                <Tooltip content="Remove group by experiment variation">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => handleRemoveDimension(i)}
                    aria-label="Remove group by experiment variation"
                  >
                    <PiX size={14} />
                  </Button>
                </Tooltip>
              </Flex>
              {experimentFailed && (
                <Callout status="error">
                  Unable to load the experiment&apos;s variations.{" "}
                  <Link onClick={() => retryExperiment()}>Try again</Link>
                </Callout>
              )}
              <MultiSelectField
                label="Variations"
                size="md"
                value={populationExperiment ? (dim.variationIds ?? []) : []}
                placeholder={variationsUnavailableReason ?? "All variations"}
                disabled={!populationExperiment}
                sort={false}
                showCopyButton={false}
                options={variationOptions.map((v) => ({
                  label: v.name,
                  value: v.id,
                }))}
                formatOptionLabel={({ value, label }) => (
                  <VariationLabel
                    number={(populationExperiment?.variations ?? []).findIndex(
                      (v) => v.id === value,
                    )}
                    name={label}
                    disableTooltip
                  />
                )}
                onChange={(ids) => handleShownVariationsChange(i, ids)}
              />
            </Flex>
          );
        }
        if (!isGroupByDimension(dim)) return null; // Skip date and slice dimensions for now
        const isStatic = dim.dimensionType === "static";
        const pinnedValues = isStatic ? dim.values : [];
        const valueOptions = getColumnTopValues(
          draftExploreState.dataset,
          dim.column,
          getFullFactTableById,
          getFactMetricById,
        ).map((v) => ({ label: v, value: v }));
        const groupByName = dim.column
          ? commonColumns.find((c) => c.column === dim.column)?.name ||
            dim.column
          : draftExploreState.dimensions
              .slice(0, i + 1)
              .filter(isGroupByDimension).length;
        const removeLabel = `Remove group by ${groupByName}`;

        return (
          <Flex
            key={i}
            direction="column"
            gap="0"
            p="2"
            className={styles.dimensionCard}
          >
            <Flex direction="row" gap="2" align="center">
              <SelectField
                size="md"
                containerStyle={{ flex: 1, minWidth: 0 }}
                value={dim.column || ""}
                onChange={(val) => handleColumnChange(i, val)}
                options={getColumnOptionsForDimension(i)}
                placeholder="Select dimension..."
                sort={false}
                forceUndefinedValueToNull
              />
              <Tooltip content={removeLabel}>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => handleRemoveDimension(i)}
                  aria-label={removeLabel}
                >
                  <PiX size={14} />
                </Button>
              </Tooltip>
            </Flex>

            <Flex direction="row" gap="2" mt="2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  setAdvancedSettingsOpen((prev) => {
                    const next = [...prev];
                    next[i] = !next[i];
                    return next;
                  })
                }
              >
                <Flex direction="row" gap="2" align="center">
                  {advancedSettingsOpen[i] ? (
                    <PiCaretDown size={14} />
                  ) : (
                    <PiCaretRight size={14} />
                  )}
                  <Text size="sm" weight="medium">
                    Advanced Options
                  </Text>
                </Flex>
              </Button>
            </Flex>
            <Collapse open={advancedSettingsOpen[i]} duration={100}>
              <Flex direction="column" gap="2" mt="1">
                <Tooltip enabled={!dim.column} content="Select a column first.">
                  <Flex direction="column" gap="2">
                    <SelectField
                      label="Breakdown type"
                      size="md"
                      disabled={!dim.column}
                      value={dim.dimensionType}
                      onChange={(val) =>
                        handleDimensionTypeChange(
                          i,
                          val as GroupByDimension["dimensionType"],
                        )
                      }
                      options={BREAKDOWN_TYPE_OPTIONS}
                      sort={false}
                      containerStyle={{ marginBottom: 0 }}
                    />
                  </Flex>
                </Tooltip>

                {!isStatic && (
                  <Field
                    label="Max values"
                    size="md"
                    type="number"
                    min="1"
                    max="20"
                    value={
                      localMaxValues[i] !== undefined &&
                      localMaxValues[i] !== null
                        ? localMaxValues[i]!
                        : dim.maxValues.toString()
                    }
                    onFocus={() => {
                      latestMaxValuesRef.current[i] = dim.maxValues.toString();
                    }}
                    onChange={(e) => {
                      const v = e.target.value;
                      latestMaxValuesRef.current[i] = v;
                      setLocalMaxValues((prev) => ({ ...prev, [i]: v }));
                    }}
                    onBlur={() => {
                      if (skipBlurCommitRef.current) {
                        skipBlurCommitRef.current = false;
                        return;
                      }
                      const toCommit =
                        latestMaxValuesRef.current[i] ??
                        dim.maxValues.toString();
                      commitMaxValues(i, toCommit);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        const toCommit =
                          latestMaxValuesRef.current[i] ??
                          dim.maxValues.toString();
                        commitMaxValues(i, toCommit);
                        skipBlurCommitRef.current = true;
                        (e.target as HTMLInputElement).blur();
                      }
                    }}
                  />
                )}

                {isStatic && (
                  <MultiSelectField
                    label="Values"
                    size="md"
                    value={pinnedValues}
                    onChange={(v) => handleValuesChange(i, v)}
                    options={valueOptions}
                    creatable
                    sort={false}
                    placeholder="Pin specific values..."
                    helpText={`Select up to ${MAX_PINNED_DIMENSION_VALUES} values.`}
                    showCopyButton={false}
                  />
                )}
              </Flex>
            </Collapse>
          </Flex>
        );
      })}
    </Flex>
  );
}
