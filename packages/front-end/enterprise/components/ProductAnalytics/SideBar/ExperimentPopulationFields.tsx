import React, { useMemo } from "react";
import { Flex } from "@radix-ui/themes";
import { omit } from "lodash";
import type { ExperimentExposurePopulationSource } from "shared/validators";
import { getExposureQueryIdentifierTypes } from "shared/util";
import SelectField from "@/components/Forms/SelectField";
import Callout from "@/ui/Callout";
import HelperText from "@/ui/HelperText";
import { Select, SelectItem } from "@/ui/Select";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useExperiments } from "@/hooks/useExperiments";

// Radix Select items can't use an empty string.
const LATEST_PHASE = "__latest__";
const ALL_VARIATIONS = "__all__";

/**
 * Chooses the experiment, phase and variation behind a metric chart's ad-hoc
 * population. Rendered only once that kind of population is picked, so the
 * experiment list isn't fetched for every chart.
 */
export default function ExperimentPopulationFields({
  source,
  unit,
  datasource,
  onChange,
}: {
  source: ExperimentExposurePopulationSource;
  /** The chart's identifier type; members are counted by it. */
  unit: string;
  datasource: string;
  onChange: (source: ExperimentExposurePopulationSource) => void;
}) {
  const { project, getDatasourceById } = useDefinitions();
  const { experiments, loading, error } = useExperiments(
    project,
    false,
    "standard",
  );

  const exposureQueries = useMemo(
    () => getDatasourceById(datasource)?.settings?.queries?.exposure ?? [],
    [getDatasourceById, datasource],
  );

  const selected = experiments.find((e) => e.id === source.experimentId);
  const options = useMemo(() => {
    const fits = experiments.filter((e) => {
      if (e.datasource !== datasource || !e.phases.length) return false;
      const exposureQuery = exposureQueries.find(
        (q) => q.id === e.exposureQueryId,
      );
      return (
        !!exposureQuery &&
        getExposureQueryIdentifierTypes(exposureQuery).includes(unit)
      );
    });
    // Keep the applied experiment listed once it no longer fits, so the
    // select still names it.
    if (selected && !fits.includes(selected)) fits.push(selected);
    return fits.map((e) => ({ label: e.name, value: e.id }));
  }, [experiments, datasource, exposureQueries, unit, selected]);

  if (error) {
    return <Callout status="error">Unable to load experiments.</Callout>;
  }

  const missing = !loading && !!source.experimentId && !selected;

  return (
    <Flex direction="column" gap="2">
      <SelectField
        label="Experiment"
        value={source.experimentId}
        options={options}
        placeholder={loading ? "Loading..." : "Select an experiment..."}
        disabled={loading}
        onChange={(experimentId) =>
          onChange({ type: "experimentExposure", experimentId })
        }
      />
      {!loading && !options.length && (
        <HelperText status="warning">
          No experiments on this Data Source have an assignment query with the{" "}
          {unit} identifier type.
        </HelperText>
      )}
      {missing && (
        <Callout status="warning">
          This experiment was deleted or you don&apos;t have access to it.
          Choose another experiment or None.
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
          {selected.variations.map((variation) => (
            <SelectItem key={variation.id} value={variation.id}>
              {variation.name}
            </SelectItem>
          ))}
        </Select>
      )}
      {selected && (
        <HelperText status="info">
          Includes users exposed during the phase. Only events after a
          user&apos;s first exposure are counted. Over time, shares of the
          population are cumulative: users exposed so far, and what they have
          done since.
        </HelperText>
      )}
    </Flex>
  );
}
