import { resolveAnalysisIdentifierType } from "shared/util";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { useDefinitions } from "@/services/DefinitionsContext";

/** The identifier an experiment counts its units by; null when unknown. */
export default function useExperimentIdentifierType(
  experiment: Pick<
    ExperimentInterfaceStringDates,
    "datasource" | "exposureQueryId" | "exposureQueryIdentifierType"
  >,
): string | null {
  const { getDatasourceById } = useDefinitions();
  const settings = experiment.datasource
    ? getDatasourceById(experiment.datasource)?.settings
    : undefined;
  return (
    resolveAnalysisIdentifierType(
      settings?.queries?.exposure?.find(
        (q) => q.id === experiment.exposureQueryId,
      ),
      experiment.exposureQueryIdentifierType,
    ) || null
  );
}
