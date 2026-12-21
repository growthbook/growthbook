import { useState } from "react";
import type { DataSourceInterface } from "shared/types/datasource";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { usePopulations } from "@/hooks/usePopulations";
import {
  usePopulationStepSources,
  usePopulationStepSourcesInFull,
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
  const { getDatasourceById } = useDefinitions();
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
  const fromDefinitions = usePopulationStepSources(
    candidates.flatMap((c) => c.population.steps),
  );
  // Only candidates the definitions reject can gain from sources read in full.
  const inFull = usePopulationStepSourcesInFull(
    fromDefinitions.attachSources,
    getRejectedCandidateSteps({
      candidates,
      attributeKey,
      attachSources: fromDefinitions.attachSources,
    }),
  );
  // Read once, so a default date range doesn't move while the user looks at it.
  const [now] = useState(() => new Date());
  const options = getPopulationImportOptions({
    candidates,
    attributeKey,
    attachSources: inFull.attachSources,
    now,
  });

  return {
    options,
    populationCount: populations.length,
    loading: loading || fromDefinitions.loading || inFull.loading,
    error,
    /** Set when the Populations that read an experiment are left out of `options`. */
    experimentsError: fromDefinitions.experimentsError,
    retryExperiments: fromDefinitions.retryExperiments,
  };
}
