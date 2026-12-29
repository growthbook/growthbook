import { useMemo } from "react";
import { useExperiments } from "@/hooks/useExperiments";
import { useExperimentById } from "@/hooks/useExperimentById";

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
    hasLoaded: listHasLoaded,
    error: listError,
    mutateExperiments,
  } = useExperiments(project, false, "standard", { enabled });
  // A failed refresh keeps the list it had.
  const listFailed = !!listError && !listHasLoaded;
  // The list leaves out archived experiments and other Projects.
  const selectedIsUnlisted =
    enabled &&
    !!selectedExperimentId &&
    !listLoading &&
    !listFailed &&
    !listedExperiments.some((e) => e.id === selectedExperimentId);
  const selected = useExperimentById(
    selectedIsUnlisted ? selectedExperimentId : null,
  );
  const experiments = useMemo(
    () =>
      selected.experiment
        ? [...listedExperiments, selected.experiment]
        : listedExperiments,
    [listedExperiments, selected.experiment],
  );

  return {
    experiments,
    loading: listLoading || selected.loading,
    listFailed,
    failed: listFailed || selected.failed,
    retry: () => (listFailed ? mutateExperiments() : selected.retry()),
  };
}
