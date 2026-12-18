import { useMemo } from "react";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import useApi from "@/hooks/useApi";
import { useExperiments } from "@/hooks/useExperiments";
import { ApiCallError } from "@/services/apiCallError";

/**
 * The experiments a population can be built from: the standard experiments in
 * a Project, plus the one already selected when the list leaves it out.
 */
export function usePopulationExperiments({
  project,
  selectedExperimentId,
  enabled,
}: {
  /** Undefined lists every Project's experiments. */
  project: string | undefined;
  /** Empty when no experiment is selected yet. */
  selectedExperimentId: string;
  enabled: boolean;
}) {
  const {
    experiments: listedExperiments,
    loading: listLoading,
    error: listError,
    mutateExperiments,
  } = useExperiments(project, false, "standard", { enabled });
  // The list leaves out archived experiments and other Projects.
  const selectedIsUnlisted =
    !!selectedExperimentId &&
    !listLoading &&
    !listError &&
    !listedExperiments.some((e) => e.id === selectedExperimentId);
  const {
    data: selectedData,
    error: selectedError,
    mutate: retrySelected,
  } = useApi<{ experiment: ExperimentInterfaceStringDates }>(
    `/experiment/${selectedExperimentId}`,
    { shouldRun: () => selectedIsUnlisted },
  );
  // A 404 means the experiment was deleted or can't be read, which is not a
  // failure to retry.
  const selectedFailed =
    selectedIsUnlisted &&
    !!selectedError &&
    !(selectedError instanceof ApiCallError && selectedError.status === 404);
  const selectedExperiment = selectedIsUnlisted
    ? (selectedData?.experiment ?? null)
    : null;
  const experiments = useMemo(
    () =>
      selectedExperiment
        ? [...listedExperiments, selectedExperiment]
        : listedExperiments,
    [listedExperiments, selectedExperiment],
  );

  return {
    experiments,
    loading:
      listLoading || (selectedIsUnlisted && !selectedData && !selectedError),
    listFailed: !!listError,
    failed: !!listError || selectedFailed,
    retry: () => (listError ? mutateExperiments() : retrySelected()),
  };
}
