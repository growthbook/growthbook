import { DELETED_PHASE } from "shared/experiments";
import type { DataSourceInterfaceWithParams } from "shared/types/datasource";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import type { SavedExperimentExposurePopulationStep } from "shared/validators";
import type { PopulationSourceState } from "@/components/Populations/sources/populationSource";
import { getExperimentPopulationUnits } from "@/enterprise/components/ProductAnalytics/metricMixing";

/** How an experiment Population finds the Data Source it reads from. */
export type ExperimentDatasources = {
  /** Null for a new Population, which takes its experiment's Data Source. */
  savedDatasourceId: string | null;
  getDatasourceById: (id: string) => DataSourceInterfaceWithParams | null;
};

export function getExperimentDatasourceId(
  experiment: ExperimentInterfaceStringDates,
  { savedDatasourceId }: ExperimentDatasources,
): string {
  return savedDatasourceId ?? experiment.datasource;
}

export function getExperimentSupportedIdTypes(
  experiment: ExperimentInterfaceStringDates,
  datasources: ExperimentDatasources,
): string[] {
  const datasourceId = getExperimentDatasourceId(experiment, datasources);
  return getExperimentPopulationUnits(experiment, {
    datasourceId,
    datasource: datasources.getDatasourceById(datasourceId),
    units: null,
  });
}

export function resolveExperimentSource(
  step: SavedExperimentExposurePopulationStep,
  {
    experiments,
    datasources,
  }: {
    experiments:
      | { status: "loading" | "failed" }
      /** `selected` is null when the experiment was deleted or can't be read. */
      | { status: "loaded"; selected: ExperimentInterfaceStringDates | null };
    datasources: ExperimentDatasources;
  },
): PopulationSourceState {
  const { savedDatasourceId } = datasources;
  const unchosen = (todo: string): PopulationSourceState => ({
    datasourceId: savedDatasourceId,
    todo: [todo],
    chosen: null,
  });
  if (experiments.status !== "loaded") {
    return unchosen(
      experiments.status === "loading"
        ? "wait for the experiments to load"
        : "reload the experiments",
    );
  }
  if (!step.source.experimentId) return unchosen("select an experiment");

  const experiment = experiments.selected;
  const { phase } = step;
  const getTodo = (): string[] => {
    if (!experiment) return ["select another experiment"];
    if (phase !== DELETED_PHASE) return [];
    return [
      experiment.phases.length
        ? "choose another phase"
        : "select another experiment",
    ];
  };
  return {
    datasourceId: experiment
      ? getExperimentDatasourceId(experiment, datasources)
      : savedDatasourceId,
    todo: getTodo(),
    chosen: {
      stepWithSource: { type: "experimentExposure", step, experiment },
      projectDependencies: {
        factTables: [],
        experiments: experiment ? [experiment] : [],
      },
      supportedIdTypes: experiment
        ? getExperimentSupportedIdTypes(experiment, datasources)
        : null,
      step: experiment && phase !== DELETED_PHASE ? { ...step, phase } : null,
    },
  };
}
