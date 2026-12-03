import React, { useMemo } from "react";
import { Flex } from "@radix-ui/themes";
import { omit } from "lodash";
import type { ExperimentExposurePopulationSource } from "shared/validators";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import SelectField from "@/components/Forms/SelectField";
import Callout from "@/ui/Callout";
import HelperText from "@/ui/HelperText";
import LabelWithHelp from "@/ui/LabelWithHelp";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
import VariationLabel from "@/ui/VariationLabel";
import { Select, SelectItem } from "@/ui/Select";
import { useDefinitions } from "@/services/DefinitionsContext";
import {
  experimentFitsPopulationChart,
  getExperimentIdentifierTypes,
} from "@/enterprise/components/ProductAnalytics/metricMixing";

// Radix Select items can't use an empty string.
const LATEST_PHASE = "__latest__";
const ALL_VARIATIONS = "__all__";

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
  const { options, selectedFits } = useMemo(() => {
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
    return {
      options: listed.map((e) => ({ label: e.name, value: e.id })),
      selectedFits,
    };
  }, [experiments, datasource, datasourceObj, units, unit, selected]);

  if (error) {
    return (
      <Callout status="error">
        Unable to load experiments. <Link onClick={onRetry}>Try again</Link>
      </Callout>
    );
  }

  const missing = !loading && !!source.experimentId && !selected;

  return (
    <Flex direction="column" gap="2">
      {/* The label sits outside the legacy select, laid out as @/ui/Select
          lays out its own, so it lines up with the selects around it. */}
      <Flex direction="column">
        <Text as="label" weight="medium">
          <LabelWithHelp
            label="Experiment"
            help="Members are those exposed during the phase. Only events after a member's first exposure count. On a chart by date, % of Population and per-member values are running totals up to each day, not that day alone."
          />
        </Text>
        <SelectField
          // Kept for its search, since the experiment list can be long.
          aria-label="Experiment"
          value={source.experimentId}
          options={options}
          placeholder={loading ? "Loading..." : "Select an experiment..."}
          disabled={loading}
          onChange={(experimentId) => {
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
        />
      </Flex>
      {!loading && !options.length && (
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
          This experiment can&apos;t be used with the {unit} identifier type on
          this Data Source. Choose another experiment or identifier type.
        </Callout>
      )}
      {selected && selected.phases.length > 1 && (
        <Select
          label="Phase"
          labelWeight="medium"
          value={
            source.phase === undefined ? LATEST_PHASE : String(source.phase)
          }
          setValue={(value) => {
            const rest = omit(source, "phase");
            onChange(
              value === LATEST_PHASE
                ? rest
                : { ...rest, phase: parseInt(value, 10) },
            );
          }}
        >
          <SelectItem value={LATEST_PHASE}>Latest phase</SelectItem>
          {selected.phases.map((phase, i) => (
            <SelectItem key={i} value={String(i)}>
              {phase.name ? `Phase ${i + 1}: ${phase.name}` : `Phase ${i + 1}`}
            </SelectItem>
          ))}
        </Select>
      )}
      {selected && (
        <Select
          label="Variation"
          labelWeight="medium"
          value={source.variationIds?.[0] ?? ALL_VARIATIONS}
          setValue={(value) => {
            const rest = omit(source, "variationIds");
            onChange(
              value === ALL_VARIATIONS
                ? rest
                : { ...rest, variationIds: [value] },
            );
          }}
        >
          <SelectItem value={ALL_VARIATIONS}>All variations</SelectItem>
          {selected.variations.map((variation, i) => (
            <SelectItem
              key={variation.id}
              value={variation.id}
              textValue={variation.name}
            >
              <VariationLabel number={i} name={variation.name} disableTooltip />
            </SelectItem>
          ))}
        </Select>
      )}
    </Flex>
  );
}
