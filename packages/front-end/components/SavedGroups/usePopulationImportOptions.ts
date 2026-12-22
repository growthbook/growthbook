import { useState } from "react";
import { splitPopulationStepsByType } from "shared/populations";
import type { DataSourceInterface } from "shared/types/datasource";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { usePopulations } from "@/hooks/usePopulations";
import {
  useExperimentStepSources,
  useFactTableStepSources,
} from "@/hooks/usePopulationStepSources";
import {
  getRejectedCandidateSteps,
  getPopulationImportCandidates,
  getPopulationImportOptions,
} from "@/components/SavedGroups/populationImportOptions";

/** The Populations that can fill a remote group by this attribute. */
export function usePopulationImportOptions(
  attributeKey: string,
  groupProjects: string[],
) {
  const { getDatasourceById, getFactTableById } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const { populations, loading, error } = usePopulations();

  const candidates = getPopulationImportCandidates({
    populations,
    groupProjects,
    getDatasourceById,
    attributeKey,
    canQuery: (datasource: Pick<DataSourceInterface, "projects">) =>
      permissionsUtil.canRunProductAnalyticsExplorationQueries(
        datasource,
        "population",
      ),
  });
  const steps = splitPopulationStepsByType(
    candidates.flatMap((c) => c.population.steps),
  );
  const experiments = useExperimentStepSources(steps.experimentExposure);
  // Only candidates the definitions reject can gain from a table read in full.
  const rejectedSteps = getRejectedCandidateSteps({
    candidates,
    attributeKey,
    sources: {
      getFactTable: getFactTableById,
      getExperiment: experiments.getExperiment,
    },
  });
  const factTables = useFactTableStepSources(
    splitPopulationStepsByType(rejectedSteps).factTable,
  );
  // Read once, so a default date range doesn't move while the user looks at it.
  const [now] = useState(() => new Date());
  const options = getPopulationImportOptions({
    candidates,
    attributeKey,
    sources: {
      getFactTable: factTables.getFactTable,
      getExperiment: experiments.getExperiment,
    },
    now,
  });

  return {
    options,
    populationCount: populations.length,
    loading: loading || experiments.status === "loading" || factTables.loading,
    error,
    /** While `failed`, the Populations that read an experiment are left out of `options`. */
    experiments: { status: experiments.status, retry: experiments.retry },
  };
}
