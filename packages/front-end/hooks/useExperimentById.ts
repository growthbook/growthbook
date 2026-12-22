import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import useApi from "@/hooks/useApi";
import { isNotFoundError } from "@/services/apiCallError";

export function useExperimentById(experimentId: string | null) {
  const { data, error, mutate } = useApi<{
    experiment: ExperimentInterfaceStringDates;
  }>(`/experiment/${experimentId}`, {
    shouldRun: () => experimentId !== null,
  });
  return {
    /** Null while loading, and when the experiment was deleted or can't be read. */
    experiment: data?.experiment ?? null,
    loading: experimentId !== null && !data && !error,
    // A 404 means the experiment was deleted or can't be read, which a retry won't fix.
    failed: !!error && !isNotFoundError(error),
    retry: () => mutate(),
  };
}
