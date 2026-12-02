import React, { useCallback, useMemo } from "react";
import { omit } from "lodash";
import { Flex } from "@radix-ui/themes";
import { PiPlus } from "react-icons/pi";
import type { FactMetricInterface } from "shared/types/fact-table";
import {
  isSavedExplorationPopulation,
  type MetricValue,
} from "shared/validators";
import {
  getPopulationStepFactTableId,
  getSinglePopulationStep,
} from "shared/populations";
import {
  configHasPopulation,
  getMetricIdentifierTypes,
} from "shared/enterprise";
import SelectField, {
  GroupedValue,
  SingleValue,
} from "@/components/Forms/SelectField";
import MetricName from "@/components/Metrics/MetricName";
import Button from "@/ui/Button";
import { Select, SelectItem } from "@/ui/Select";
import { useDefinitions } from "@/services/DefinitionsContext";
import {
  generateUniqueValueName,
  getShowAsChoice,
} from "@/enterprise/components/ProductAnalytics/util";
import {
  getMetricValuesUnitState,
  getPopulationConflict,
  getReadOnlyUnit,
  getUnitConflict,
  getUnitPicker,
  orderEnabledOptionsFirst,
  setMetricValuesUnit,
} from "@/enterprise/components/ProductAnalytics/metricMixing";
import { useExplorerContext } from "@/enterprise/components/ProductAnalytics/ExplorerContext";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import { useUser } from "@/services/UserContext";
import { usePopulations } from "@/hooks/usePopulations";
import styles from "./ValueCard.module.scss";
import PopulationPicker from "./PopulationPicker";
import ShowAsInput from "./ShowAsInput";
import ValueCard from "./ValueCard";

export default function MetricTabContent() {
  const {
    draftExploreState,
    setDraftExploreState,
    addValueToDataset,
    updateValueInDataset,
  } = useExplorerContext();
  const { factMetrics, getFactTableById, getFactMetricById, project } =
    useDefinitions();
  const { permissionsUtil } = useUser();

  const values: MetricValue[] =
    draftExploreState.dataset?.type === "metric"
      ? draftExploreState.dataset.values
      : [];
  const hasPopulation = configHasPopulation(draftExploreState);
  // The applied Population's Fact Table, which every metric must read from.
  // Shares PopulationPicker's request; null until the Population loads.
  const population =
    draftExploreState.dataset?.type === "metric"
      ? draftExploreState.dataset.population
      : undefined;
  const populationId =
    population && isSavedExplorationPopulation(population)
      ? population.populationId
      : null;
  const { populations } = usePopulations(undefined, {
    enabled: populationId !== null,
  });
  const appliedPopulation =
    populations.find((p) => p.id === populationId) ?? null;
  const appliedStep = appliedPopulation
    ? getSinglePopulationStep(appliedPopulation)
    : null;
  const populationFactTableId = appliedStep
    ? getPopulationStepFactTableId(appliedStep)
    : null;
  const hasAdHocPopulation =
    !!population && !isSavedExplorationPopulation(population);
  const populationFactTable = useMemo(
    () =>
      populationFactTableId !== null
        ? {
            id: populationFactTableId,
            name: getFactTableById(populationFactTableId)?.name ?? null,
          }
        : null,
    [getFactTableById, populationFactTableId],
  );
  const unitState = getMetricValuesUnitState(
    values,
    getFactMetricById,
    getFactTableById,
  );
  const unitPicker = getUnitPicker(values, unitState, getFactMetricById);

  // Build the base grouped options list for this datasource. All metrics are
  // always shown; compat is enforced per-slot via isOptionDisabled so users
  // get a visual hint + tooltip instead of a silently shorter list.
  const groupedOptions = useMemo(() => {
    const grouped: GroupedValue[] = [];
    const managedMetrics: SingleValue[] = [];
    const unManagedMetrics: SingleValue[] = [];
    factMetrics.forEach((m) => {
      if (m.datasource !== draftExploreState.datasource) return;
      // The Explorer can't chart funnel or compound metrics yet.
      if (m.metricType === "funnel" || m.metricType === "compound") return;
      if (m.managedBy) {
        managedMetrics.push({ label: m.name, value: m.id });
      } else {
        unManagedMetrics.push({ label: m.name, value: m.id });
      }
    });
    if (managedMetrics.length > 0) {
      grouped.push({ label: "Official Metrics", options: managedMetrics });
    }
    if (unManagedMetrics.length > 0) {
      grouped.push({ label: "", options: unManagedMetrics });
    }
    return grouped.length > 1
      ? grouped
      : grouped.length === 1
        ? grouped[0].options
        : [];
  }, [factMetrics, draftExploreState.datasource]);

  /** The unit a metric in `slotIdx` must offer to keep the chart on one unit
   *  (or null when the other metrics have none, or already mix units). */
  const getLockedUnitForSlot = (slotIdx: number): string | null => {
    const others = getMetricValuesUnitState(
      values.filter((_, i) => i !== slotIdx),
      getFactMetricById,
      getFactTableById,
    );
    return others.isMixed ? null : others.unit;
  };

  /** Why `metric` can't go in a slot with these locks, or null if it can. */
  const getDisabledReason = useCallback(
    (metric: FactMetricInterface, lockedUnit: string | null): string | null => {
      if (populationFactTable !== null || hasAdHocPopulation) {
        const conflict = getPopulationConflict(
          metric,
          populationFactTable,
          getFactTableById,
        );
        if (conflict !== null) return conflict;
      }
      return getUnitConflict(metric, lockedUnit, getFactTableById);
    },
    [getFactTableById, populationFactTable, hasAdHocPopulation],
  );

  // Each slot lists its enabled metrics first. Slots with the same locks share
  // one list, and lists are kept between renders so SelectField doesn't
  // re-clone every metric option on each edit.
  const getOrderedOptions = useMemo(() => {
    const orderedByLocks = new Map<string, (SingleValue | GroupedValue)[]>();
    return (lockedUnit: string | null) => {
      const key = lockedUnit ?? "";
      let ordered = orderedByLocks.get(key);
      if (!ordered) {
        ordered = orderEnabledOptionsFirst(groupedOptions, (metricId) => {
          const metric = getFactMetricById(metricId);
          return !!metric && getDisabledReason(metric, lockedUnit) !== null;
        });
        orderedByLocks.set(key, ordered);
      }
      return ordered;
    };
  }, [groupedOptions, getFactMetricById, getDisabledReason]);

  const handleUnitChange = (unit: string) =>
    setDraftExploreState((prev) => {
      if (prev.type !== "metric") return prev;
      const nextValues = setMetricValuesUnit(
        prev.dataset.values,
        unit,
        getFactMetricById,
      );
      // The Population counts members by the chart's identifier type.
      const nextDataset = { ...prev.dataset, values: nextValues };
      if (prev.dataset.population) {
        nextDataset.population = { ...prev.dataset.population, unit };
      }
      return { ...prev, dataset: nextDataset };
    });

  return (
    <Flex direction="column" gap="4">
      {!values.length && (
        <Text size="sm" color="text-low">
          Add at least one metric to chart
        </Text>
      )}

      {values.map((v, idx) => {
        const lockedUnit = getLockedUnitForSlot(idx);
        const disabledReasonFor = (metricId: string) => {
          const metric = getFactMetricById(metricId);
          return metric ? getDisabledReason(metric, lockedUnit) : null;
        };
        const { options: showAsOptions, showAs } = getShowAsChoice(
          v,
          draftExploreState.showAs,
          getFactMetricById,
          hasPopulation,
        );
        return (
          <ValueCard
            key={idx}
            index={idx}
            readOnlyUnit={getReadOnlyUnit(
              v,
              unitState.isMixed,
              getFactMetricById,
            )}
            filterActions={
              <ShowAsInput
                options={showAsOptions}
                value={showAs}
                setValue={(next) =>
                  updateValueInDataset(idx, { ...v, showAs: next })
                }
                unit={v.unit}
                metricName={v.name.trim() || `Metric ${idx + 1}`}
                metricType={getFactMetricById(v.metricId)?.metricType}
              />
            }
          >
            <Flex direction="column">
              <SelectField
                size="legacy"
                className={styles.metricSelect}
                value={v.metricId}
                disabled={
                  !permissionsUtil.canRunMetricQueries({
                    projects: [project],
                  }) && !permissionsUtil.canRunMetricQueries({ projects: [] })
                }
                onChange={(val) => {
                  const newMetric = getFactMetricById(val);
                  // Keep the chart's unit (or this slot's, when it's the only
                  // metric) if the new metric offers it; otherwise
                  // fillMissingUnits picks one.
                  const unit = lockedUnit ?? v.unit;
                  const newIdentifierTypes = newMetric
                    ? getMetricIdentifierTypes(newMetric, getFactTableById)
                    : [];
                  // A new metric starts from its own inferred showAs.
                  const updates = {
                    ...omit(v, "showAs"),
                    metricId: val,
                    unit:
                      unit && newIdentifierTypes.includes(unit) ? unit : null,
                    name: newMetric?.name
                      ? generateUniqueValueName(
                          newMetric.name,
                          // Tab content only renders for "metric" datasets.
                          draftExploreState.dataset.type === "metric"
                            ? draftExploreState.dataset.values
                            : [],
                        )
                      : v.name,
                  } as MetricValue;

                  updateValueInDataset(idx, updates as MetricValue);
                }}
                options={getOrderedOptions(lockedUnit)}
                isOptionDisabled={(option) =>
                  "value" in option && disabledReasonFor(option.value) !== null
                }
                formatOptionLabel={({ value }, meta) => {
                  const metric = getFactMetricById(value);
                  if (!metric) return value;
                  // Only attach the restriction tooltip inside the open menu
                  // (not in the selected-value display) so it doesn't fire on
                  // every hover over the selected option.
                  const disabledReason =
                    meta.context === "menu" ? disabledReasonFor(value) : null;
                  if (!disabledReason) return <MetricName metric={metric} />;
                  // Badge tooltip off: one tooltip per option.
                  return (
                    <Tooltip content={disabledReason}>
                      <span>
                        <MetricName metric={metric} disableTooltip />
                      </span>
                    </Tooltip>
                  );
                }}
                formatGroupLabel={({ label }) => {
                  return label;
                }}
                sort={false}
                placeholder="Select metric..."
                forceUndefinedValueToNull
              />
            </Flex>
          </ValueCard>
        );
      })}
      <Button
        size="md"
        variant="outline"
        icon={<PiPlus size={14} />}
        onClick={() => addValueToDataset("metric")}
      >
        Add metric
      </Button>
      {/* An applied Population stays clearable with no metric selected. */}
      {(unitPicker || hasPopulation) && (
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
          <PopulationPicker unit={unitPicker?.value ?? null} />
          {unitPicker && (
            <Select
              label="Identifier type"
              labelWeight="medium"
              value={unitPicker.value ?? undefined}
              placeholder={unitPicker.placeholder}
              disabled={unitPicker.disabledReason !== null}
              error={unitPicker.disabledReason ?? undefined}
              errorLevel="warning"
              setValue={handleUnitChange}
            >
              {unitPicker.options.map((unit) => (
                <SelectItem key={unit} value={unit}>
                  {unit}
                </SelectItem>
              ))}
            </Select>
          )}
        </Flex>
      )}
    </Flex>
  );
}
