import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import useApi from "@/hooks/useApi";
import { isNotFoundError } from "@/services/apiCallError";

// `missing` is a deleted or unreadable experiment; `failed` can be retried.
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
