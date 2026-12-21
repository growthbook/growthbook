import React, { useId, useMemo, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiPlus, PiX } from "react-icons/pi";
import { omit } from "lodash";
import { getValidDate } from "shared/dates";
import { DELETED_PHASE } from "shared/experiments";
import type { SavedExperimentExposurePopulationStep } from "shared/validators";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import SelectField from "@/components/Forms/SelectField";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import HelperText from "@/ui/HelperText";
import LabelWithHelp from "@/ui/LabelWithHelp";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
import MultiSelectField from "@/ui/MultiSelectField";
import VariationLabel from "@/ui/VariationLabel";
import { Select, SelectItem } from "@/ui/Select";
import { useDefinitions } from "@/services/DefinitionsContext";
import { formatPhaseName } from "@/components/Populations/populationUtils";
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

type UsedBy = "chart" | "population";

const EXPERIMENT_MEMBERS_HELP =
  "Members are those exposed during the phase. Only events after a member's first exposure and before the phase ends count.";

const MESSAGES: Record<
  UsedBy,
  {
    experimentHelp: string;
    experimentMissing: string;
    identifierTypeFix: string;
    noPhasesLeft: string;
  }
> = {
  chart: {
    experimentHelp: `${EXPERIMENT_MEMBERS_HELP} On a chart by date, % of Population and per-member values are running totals up to each day, not that day alone.`,
    experimentMissing:
      "This experiment was deleted or you don't have access to it. Choose another experiment or All users.",
    identifierTypeFix: "Choose another experiment or change Counted by.",
    noPhasesLeft:
      "The phase this chart used was deleted and the experiment has no phases left. Choose another experiment or All users.",
  },
  population: {
    experimentHelp: EXPERIMENT_MEMBERS_HELP,
    experimentMissing:
      "This experiment was deleted or you don't have access to it. Choose another experiment.",
    identifierTypeFix:
      "Choose another experiment or change the identifier types.",
    noPhasesLeft:
      "The phase this Population used was deleted and the experiment has no phases left. Choose another experiment.",
  },
};

export default function ExperimentPopulationFields({
  usedBy,
  step,
  unit,
  datasource,
  units,
  experiments,
  noExperimentsMessage,
  loading,
  error,
  onRetry,
  onChange,
}: {
  /** What the step belongs to, which the messages name. */
  usedBy: UsedBy;
  /** A saved Population's step may pin a phase that was deleted. */
  step: SavedExperimentExposurePopulationStep;
  /**
   * The identifier type members are counted by. Null before one is chosen,
   * when the experiment supplies it.
   */
  unit: string | null;
  /**
   * The Data Source experiments must read from. Null for a new Population,
   * which takes the Data Source of the experiment chosen.
   */
  datasource: string | null;
  /**
   * The identifier types the chart's metrics can be counted by; an experiment
   * with any of them is offered, and choosing it switches to one it has. Null
   * before any metric is chosen, when the experiment supplies it.
   */
  units: string[] | null;
  experiments: ExperimentInterfaceStringDates[];
  /** Shown when no experiment can be offered. */
  noExperimentsMessage: string;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  /** `unit` is set when the experiment chosen lacks the current identifier type. */
  onChange: (
    step: SavedExperimentExposurePopulationStep,
    unit?: string,
  ) => void;
}) {
  const messages = MESSAGES[usedBy];
  const experimentSelectId = useId();
  const variationSelectId = useId();
  // Opened from the link; a filter with variations chosen shows without it.
  const [addingVariationFilter, setAddingVariationFilter] = useState(false);
  const { getDatasourceById } = useDefinitions();

  const selected = experiments.find((e) => e.id === step.source.experimentId);
  const { options, selectedFits } = useMemo(() => {
    const fits = (
      experiment: ExperimentInterfaceStringDates,
      units: string[] | null,
    ) => {
      const datasourceId = datasource ?? experiment.datasource;
      return experimentFitsPopulationChart(experiment, {
        datasourceId,
        datasource: getDatasourceById(datasourceId),
        units,
      });
    };
    const listed = experiments.filter((e) => fits(e, units));
    const selectedFits =
      !selected || fits(selected, unit === null ? null : [unit]);
    // Keep the applied experiment listed once it no longer fits, so the
    // select still names it.
    if (selected && !listed.includes(selected)) listed.push(selected);
    return {
      options: listed.map((e) => ({ label: e.name, value: e.id })),
      selectedFits,
    };
  }, [experiments, datasource, getDatasourceById, units, unit, selected]);

  if (error) {
    return (
      <Callout status="error">
        Unable to load experiments. <Link onClick={onRetry}>Try again</Link>
      </Callout>
    );
  }

  const latestPhase = selected ? selected.phases.length - 1 : 0;
  const pinnedPhaseDeleted = !!selected && step.phase === DELETED_PHASE;
  const hasPhaseChoice =
    !!selected &&
    (selected.phases.length > 1 ||
      (pinnedPhaseDeleted && selected.phases.length > 0));
  const getPhaseLabel = (i: number) =>
    `${formatPhaseName(selected?.phases[i], i)}${
      i === latestPhase ? " (latest)" : ""
    }`;
  const variationIds = step.variationIds ?? [];
  const showVariationFilter = addingVariationFilter || variationIds.length > 0;
  const missing = !loading && !!step.source.experimentId && !selected;

  return (
    <Flex direction="column" gap="2">
      {/* The label sits outside the legacy select, laid out as @/ui/Select
          lays out its own, so it lines up with the selects around it. */}
      <Flex direction="column">
        <Text as="label" weight="medium" htmlFor={experimentSelectId}>
          <LabelWithHelp label="Experiment" help={messages.experimentHelp} />
        </Text>
        <SelectField
          // Kept for its search, since the experiment list can be long.
          id={experimentSelectId}
          value={step.source.experimentId}
          options={options}
          placeholder={loading ? "Loading..." : "Select an experiment..."}
          disabled={loading}
          onChange={(experimentId) => {
            setAddingVariationFilter(false);
            const experiment = experiments.find((e) => e.id === experimentId);
            const types = experiment
              ? getExperimentIdentifierTypes(
                  experiment,
                  getDatasourceById(datasource ?? experiment.datasource),
                )
              : [];
            onChange(
              { source: { type: "experimentExposure", experimentId } },
              // Switch to an identifier type the experiment has, when it lacks
              // the chart's current one.
              unit !== null && types.includes(unit)
                ? undefined
                : types.find((type) => units === null || units.includes(type)),
            );
          }}
        />
      </Flex>
      {!loading && !options.length && (
        <HelperText status="warning">{noExperimentsMessage}</HelperText>
      )}
      {missing && (
        <Callout status="warning">{messages.experimentMissing}</Callout>
      )}
      {!selectedFits && (
        <Callout status="warning">
          This experiment can&apos;t be used with
          {unit === null ? (
            " any identifier type"
          ) : (
            <>
              {" the "}
              <Text mono>{unit}</Text> identifier type
            </>
          )}{" "}
          on this Data Source. {messages.identifierTypeFix}
        </Callout>
      )}
      {pinnedPhaseDeleted && !hasPhaseChoice && (
        <Callout status="warning">{messages.noPhasesLeft}</Callout>
      )}
      {selected && hasPhaseChoice && (
        <Select
          label="Phase"
          labelWeight="medium"
          error={
            pinnedPhaseDeleted
              ? "This phase was deleted. Choose another phase."
              : undefined
          }
          errorLevel="warning"
          value={String(step.phase ?? latestPhase)}
          // The dates help choose between phases in the open menu; the closed
          // select has no room for them.
          valueLabel={
            step.phase === DELETED_PHASE
              ? "Deleted phase"
              : getPhaseLabel(step.phase ?? latestPhase)
          }
          setValue={(value) => {
            const phase = parseInt(value, 10);
            const rest = omit(step, "phase");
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
            <Text as="label" weight="medium" htmlFor={variationSelectId}>
              Variations
            </Text>
            <Button
              size="sm"
              variant="ghost"
              aria-label="Remove variation filter"
              onClick={() => {
                setAddingVariationFilter(false);
                if (variationIds.length) {
                  onChange(omit(step, "variationIds"));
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
              const rest = omit(step, "variationIds");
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
    </Flex>
  );
}
