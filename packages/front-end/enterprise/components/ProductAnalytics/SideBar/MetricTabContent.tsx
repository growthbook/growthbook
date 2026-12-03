import React, { useCallback, useMemo, useState } from "react";
import { omit } from "lodash";
import { Flex } from "@radix-ui/themes";
import { PiCaretDown, PiPlus } from "react-icons/pi";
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
  dividesByPopulationCount,
  getMetricIdentifierTypes,
  getShowAsLabel,
} from "shared/enterprise";
import { useGrowthBook } from "@growthbook/growthbook-react";
import type { AppFeatures } from "shared/types/app-features";
import SelectField, {
  GroupedValue,
  SingleValue,
} from "@/components/Forms/SelectField";
import MetricName from "@/components/Metrics/MetricName";
import Button from "@/ui/Button";
import { DropdownMenu, DropdownMenuItem } from "@/ui/DropdownMenu";
import HelperText from "@/ui/HelperText";
import { useDefinitions } from "@/services/DefinitionsContext";
import {
  generateUniqueValueName,
  getShowAsChoice,
} from "@/enterprise/components/ProductAnalytics/util";
import {
  getExperimentPopulationIdentifierTypes,
  getMetricValuesUnitState,
  getPopulationConflict,
  getReadOnlyUnit,
  getUnitConflict,
  getUnitPicker,
  hasLoadedMetric,
  orderEnabledOptionsFirst,
  setMetricValuesUnit,
  type UnitPicker,
} from "@/enterprise/components/ProductAnalytics/metricMixing";
import { useExplorerContext } from "@/enterprise/components/ProductAnalytics/ExplorerContext";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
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
  const {
    factMetrics,
    getFactTableById,
    getFactMetricById,
    getDatasourceById,
    project,
  } = useDefinitions();
  const gb = useGrowthBook<AppFeatures>();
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
  const metricUnitPicker = getUnitPicker(values, unitState, getFactMetricById);
  // Before any metric is chosen, a population is counted by one of its own
  // identifier types.
  const populationUnits = !population
    ? []
    : hasAdHocPopulation
      ? getExperimentPopulationIdentifierTypes(
          getDatasourceById(draftExploreState.datasource),
        )
      : (appliedPopulation?.userIdTypes ?? []);
  const unitPicker: UnitPicker | null =
    metricUnitPicker ??
    (population && !hasLoadedMetric(values, getFactMetricById)
      ? {
          value: population.unit,
          placeholder: "Select identifier type...",
          options: populationUnits,
          disabledReason: null,
        }
      : null);
  const populationsEnabled = !!gb?.isOn("populations");
  const [unitDropdownOpen, setUnitDropdownOpen] = useState(false);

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
    if (others.isMixed) return null;
    // With no other metric to match, the population's identifier type is the
    // chart's.
    return others.unit ?? population?.unit ?? null;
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

  // Sits below the metrics, but shows before any is picked so a Population can
  // be chosen first. An applied one stays clearable with no metric selected.
  const populationSection =
    unitPicker || hasPopulation || populationsEnabled ? (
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
        <PopulationPicker
          unit={metricUnitPicker?.value ?? null}
          unitOptions={metricUnitPicker?.options ?? []}
        />
        {unitPicker && (
          // Rarely changed, so it reads as part of the sentence about who is
          // counted rather than as a field of its own.
          <Flex align="center" gap="1" wrap="wrap">
            <Text size="sm" color="text-low">
              Counted by
            </Text>
            <DropdownMenu
              open={unitDropdownOpen}
              onOpenChange={setUnitDropdownOpen}
              disabled={unitPicker.disabledReason !== null}
              trigger={
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<PiCaretDown />}
                  iconPosition="right"
                  aria-label={`Counted by ${
                    unitPicker.value ?? unitPicker.placeholder
                  }`}
                >
                  {unitPicker.value ? (
                    <Text mono>{unitPicker.value}</Text>
                  ) : (
                    unitPicker.placeholder
                  )}
                </Button>
              }
            >
              {unitPicker.options.map((unit) => (
                <DropdownMenuItem
                  key={unit}
                  onClick={() => {
                    handleUnitChange(unit);
                    setUnitDropdownOpen(false);
                  }}
                >
                  <Text mono>{unit}</Text>
                </DropdownMenuItem>
              ))}
            </DropdownMenu>
          </Flex>
        )}
        {unitPicker?.disabledReason && (
          <HelperText status="warning">{unitPicker.disabledReason}</HelperText>
        )}
      </Flex>
    ) : null;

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
        // Set when a population is applied but this metric was explicitly
        // left on a mode that doesn't measure it.
        const populationShowAs =
          hasPopulation && !dividesByPopulationCount(showAs)
            ? (showAsOptions.find(dividesByPopulationCount) ?? null)
            : null;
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
            <Flex direction="column" gap="1">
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
              {populationShowAs && (
                <Text size="sm" color="text-low">
                  Shown as {getShowAsLabel(showAs ?? "total", v.unit)}.{" "}
                  <Link
                    onClick={() =>
                      updateValueInDataset(idx, {
                        ...v,
                        showAs: populationShowAs,
                      })
                    }
                  >
                    Show as {getShowAsLabel(populationShowAs, v.unit)}
                  </Link>
                </Text>
              )}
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
      {populationSection}
    </Flex>
  );
}
