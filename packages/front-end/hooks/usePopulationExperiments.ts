import { useMemo } from "react";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import useApi from "@/hooks/useApi";
import { useExperiments } from "@/hooks/useExperiments";
import { isNotFoundError } from "@/services/apiCallError";

/**
 * The experiment a population is defined by, fetched on its own. A 404 means
 * it was deleted or can't be read (`missing`); any other error is a request
 * that can be retried (`failed`).
 */
export function usePopulationExperiment(experimentId: string, enabled = true) {
  const shouldFetch = enabled && !!experimentId;
  const { data, error, mutate } = useApi<{
    experiment: ExperimentInterfaceStringDates;
  }>(`/experiment/${experimentId}`, { shouldRun: () => shouldFetch });
  const notFound = isNotFoundError(error);
  return {
    experiment: shouldFetch ? (data?.experiment ?? null) : null,
    loading: shouldFetch && !data && !error,
    missing: shouldFetch && notFound,
    failed: shouldFetch && !!error && !notFound,
    retry: mutate,
  };
}

/**
 * The experiments a population can be defined by: the standard ones in
 * `project`, plus the chosen one when that list leaves it out because it's
 * archived or in another Project.
 */
export function usePopulationExperiments({
  project,
  selectedExperimentId,
  enabled,
}: {
  project?: string;
  selectedExperimentId: string;
  enabled: boolean;
}) {
  const {
    experiments: listed,
    loading: listLoading,
    error: listError,
    mutateExperiments,
  } = useExperiments(project, false, "standard", { enabled });
  const selectedIsUnlisted =
    enabled &&
    !listLoading &&
    !listError &&
    !listed.some((e) => e.id === selectedExperimentId);
  const selected = usePopulationExperiment(
    selectedExperimentId,
    selectedIsUnlisted,
  );
  const experiments = useMemo(
    () => (selected.experiment ? [...listed, selected.experiment] : listed),
    [listed, selected.experiment],
  );
  return {
    experiments,
    loading: listLoading || selected.loading,
    /** A failed request, not a missing experiment. */
    error: !!listError || selected.failed,
    retry: () => (listError ? mutateExperiments() : selected.retry()),
  };
}
