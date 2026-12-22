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
    error: listError,
    mutateExperiments,
  } = useExperiments(project, false, "standard", { enabled });
  // The list leaves out archived experiments and other Projects.
  const selectedIsUnlisted =
    !!selectedExperimentId &&
    !listLoading &&
    !listError &&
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
    listFailed: !!listError,
    failed: !!listError || selected.failed,
    retry: () => (listError ? mutateExperiments() : selected.retry()),
  };
}
