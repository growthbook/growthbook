import React, { ReactNode, useId, useMemo, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiPlus, PiX } from "react-icons/pi";
import { omit } from "lodash";
import { getValidDate } from "shared/dates";
import type { ExperimentExposurePopulationSource } from "shared/validators";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import SelectField from "@/components/Forms/SelectField";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import HelperText from "@/ui/HelperText";
import LabelWithHelp from "@/ui/LabelWithHelp";
import Text, { type TextWeights } from "@/ui/Text";
import Link from "@/ui/Link";
import MultiSelectField from "@/ui/MultiSelectField";
import VariationLabel from "@/ui/VariationLabel";
import { Select, SelectItem } from "@/ui/Select";
import { useDefinitions } from "@/services/DefinitionsContext";
import { formatCollapsedDateRange } from "@/enterprise/components/ProductAnalytics/comparison-chart";
import {
  experimentFitsPopulationChart,
  getExperimentIdentifierTypes,
} from "@/enterprise/components/ProductAnalytics/metricMixing";

/** When a phase ran, or null for one with no start date. */
function formatPhaseDates(phase: {
  dateStarted?: string;
  dateEnded?: string;
}): string | null {
  const start = phase.dateStarted ? getValidDate(phase.dateStarted) : null;
  if (!start) return null;
  return phase.dateEnded
    ? formatCollapsedDateRange(start, getValidDate(phase.dateEnded))
    : `Since ${formatCollapsedDateRange(start, start)}`;
}

/**
 * Chooses the experiment, phase and variations a population is defined by.
 * `children` are the caller's notices about the experiments on offer or the
 * one chosen.
 */
export function ExperimentSourceFields({
  source,
  experiments,
  loading,
  error,
  onRetry,
  onExperimentChange,
  onChange,
  labelWeight = "semibold",
  children,
}: {
  source: ExperimentExposurePopulationSource;
  /** The experiments on offer, with the one chosen so the select can name it. */
  experiments: ExperimentInterfaceStringDates[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  onExperimentChange: (experimentId: string) => void;
  /** The phase or variations of the chosen experiment changed. */
  onChange: (source: ExperimentExposurePopulationSource) => void;
  labelWeight?: TextWeights;
  children?: ReactNode;
}) {
  const experimentSelectId = useId();
  const variationSelectId = useId();
  // Opened from the link; a filter with variations chosen shows without it.
  const [addingVariationFilter, setAddingVariationFilter] = useState(false);

  const selected = experiments.find((e) => e.id === source.experimentId);
  const options = useMemo(
    () => experiments.map((e) => ({ label: e.name, value: e.id })),
    [experiments],
  );

  if (error) {
    return (
      <Callout status="error">
        Unable to load experiments. <Link onClick={onRetry}>Try again</Link>
      </Callout>
    );
  }

  const latestPhase = selected ? selected.phases.length - 1 : 0;
  const getPhaseLabel = (i: number) => {
    const phaseName = selected?.phases[i]?.name;
    return `${phaseName ? `Phase ${i + 1}: ${phaseName}` : `Phase ${i + 1}`}${
      i === latestPhase ? " (latest)" : ""
    }`;
  };
  const variationIds = source.variationIds ?? [];
  const showVariationFilter = addingVariationFilter || variationIds.length > 0;

  return (
    <>
      {/* The label sits outside the legacy select, laid out as @/ui/Select
          lays out its own, so it lines up with the selects around it. */}
      <Flex direction="column">
        <Text as="label" weight={labelWeight} htmlFor={experimentSelectId}>
          <LabelWithHelp
            label="Experiment"
            help="Members are those exposed during the phase. Only events after a member's first exposure and before the phase ends count. On a chart by date, % of Population and per-member values are running totals up to each day, not that day alone."
          />
        </Text>
        <SelectField
          // Kept for its search, since the experiment list can be long.
          id={experimentSelectId}
          value={source.experimentId}
          options={options}
          placeholder={loading ? "Loading..." : "Select an experiment..."}
          disabled={loading}
          onChange={(experimentId) => {
            setAddingVariationFilter(false);
            onExperimentChange(experimentId);
          }}
        />
      </Flex>
      {children}
      {selected && selected.phases.length > 1 && (
        <Select
          label="Phase"
          labelWeight={labelWeight}
          value={String(source.phase ?? latestPhase)}
          // The dates help choose between phases in the open menu; the closed
          // select has no room for them.
          valueLabel={getPhaseLabel(source.phase ?? latestPhase)}
          setValue={(value) => {
            const phase = parseInt(value, 10);
            const rest = omit(source, "phase");
            // The latest phase is stored as no phase, so the chart moves on
            // with the experiment when it starts another.
            onChange(phase === latestPhase ? rest : { ...rest, phase });
          }}
        >
          {selected.phases.map((phase, i) => {
            const name = getPhaseLabel(i);
            const dates = formatPhaseDates(phase);
            return (
              <SelectItem
                key={i}
                value={String(i)}
                textValue={dates ? `${name}, ${dates}` : name}
              >
                <Flex align="center" gap="2">
                  {name}
                  {dates && (
                    <Text size="sm" color="text-low" whiteSpace="nowrap">
                      {dates}
                    </Text>
                  )}
                </Flex>
              </SelectItem>
            );
          })}
        </Select>
      )}
      {selected && !showVariationFilter && (
        <Box>
          <Button
            size="sm"
            variant="ghost"
            icon={<PiPlus size={14} />}
            onClick={() => setAddingVariationFilter(true)}
          >
            Filter by variation
          </Button>
        </Box>
      )}
      {selected && showVariationFilter && (
        <Flex direction="column">
          <Flex align="center" justify="between">
            <Text as="label" weight={labelWeight} htmlFor={variationSelectId}>
              Variations
            </Text>
            <Button
              size="sm"
              variant="ghost"
              aria-label="Remove variation filter"
              onClick={() => {
                setAddingVariationFilter(false);
                if (variationIds.length) {
                  onChange(omit(source, "variationIds"));
                }
              }}
            >
              <PiX size={14} />
            </Button>
          </Flex>
          <MultiSelectField
            id={variationSelectId}
            size="md"
            autoFocus={addingVariationFilter && !variationIds.length}
            value={variationIds}
            placeholder="All variations"
            sort={false}
            showCopyButton={false}
            options={selected.variations.map((variation) => ({
              label: variation.name,
              value: variation.id,
            }))}
            formatOptionLabel={({ value, label }) => (
              <VariationLabel
                number={selected.variations.findIndex((v) => v.id === value)}
                name={label}
                disableTooltip
              />
            )}
            onChange={(ids) => {
              const rest = omit(source, "variationIds");
              // Kept in the experiment's order, whatever order they were picked.
              const ordered = selected.variations
                .map((variation) => variation.id)
                .filter((id) => ids.includes(id));
              // No variations chosen means no filter, so every variation counts.
              onChange(
                ordered.length ? { ...rest, variationIds: ordered } : rest,
              );
            }}
          />
        </Flex>
      )}
    </>
  );
}

/**
 * Chooses the experiment, phase and variation behind a metric chart's ad-hoc
 * population.
 */
export default function ExperimentPopulationFields({
  source,
  unit,
  datasource,
  units,
  experiments,
  loading,
  error,
  onRetry,
  onChange,
}: {
  source: ExperimentExposurePopulationSource;
  /** The chart's identifier type; members are counted by it. */
  unit: string;
  datasource: string;
  /**
   * The identifier types the chart's metrics can be counted by; an experiment
   * with any of them is offered, and choosing it switches to one it has. Null
   * before any metric is chosen, when the experiment supplies it.
   */
  units: string[] | null;
  experiments: ExperimentInterfaceStringDates[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  /** `unit` is set when the experiment chosen changes the identifier type. */
  onChange: (source: ExperimentExposurePopulationSource, unit?: string) => void;
}) {
  const { getDatasourceById } = useDefinitions();
  const datasourceObj = getDatasourceById(datasource);

  const selected = experiments.find((e) => e.id === source.experimentId);
  const { listed, selectedFits } = useMemo(() => {
    const listed = experiments.filter((e) =>
      experimentFitsPopulationChart(e, {
        datasourceId: datasource,
        datasource: datasourceObj,
        units,
      }),
    );
    const selectedFits =
      !selected ||
      experimentFitsPopulationChart(selected, {
        datasourceId: datasource,
        datasource: datasourceObj,
        units: [unit],
      });
    // Keep the applied experiment listed once it no longer fits, so the
    // select still names it.
    if (selected && !listed.includes(selected)) listed.push(selected);
    return { listed, selectedFits };
  }, [experiments, datasource, datasourceObj, units, unit, selected]);
  const missing = !loading && !!source.experimentId && !selected;

  return (
    <Flex direction="column" gap="2">
      <ExperimentSourceFields
        source={source}
        experiments={listed}
        loading={loading}
        error={error}
        onRetry={onRetry}
        labelWeight="medium"
        onExperimentChange={(experimentId) => {
          const experiment = experiments.find((e) => e.id === experimentId);
          const types = experiment
            ? getExperimentIdentifierTypes(experiment, datasourceObj)
            : [];
          onChange(
            { type: "experimentExposure", experimentId },
            // Switch to an identifier type the experiment has, when it lacks
            // the chart's current one.
            types.includes(unit)
              ? undefined
              : types.find((type) => units === null || units.includes(type)),
          );
        }}
        onChange={onChange}
      >
        {!loading && !listed.length && (
          <HelperText status="warning">
            No experiments on this Data Source can be used with this chart.
          </HelperText>
        )}
        {missing && (
          <Callout status="warning">
            This experiment was deleted or you don&apos;t have access to it.
            Choose another experiment or All users.
          </Callout>
        )}
        {!selectedFits && (
          <Callout status="warning">
            This experiment can&apos;t be used with the <Text mono>{unit}</Text>{" "}
            identifier type on this Data Source. Choose another experiment or
            change Counted by.
          </Callout>
        )}
      </ExperimentSourceFields>
    </Flex>
  );
}
