import { DELETED_PHASE } from "shared/experiments";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { isResourceAvailableTo } from "shared/util";
import type { SavedExperimentExposurePopulationStep } from "shared/validators";
import Text from "@/ui/Text";
import type {
  PopulationSourceContext,
  PopulationSourceEditor,
  PopulationSourceState,
} from "@/components/Populations/sources/populationSource";
import ExperimentPopulationFields, {
  EXPERIMENT_MEMBERS_HELP,
} from "@/enterprise/components/ProductAnalytics/SideBar/ExperimentPopulationFields";
import { getExperimentPopulationUnits } from "@/enterprise/components/ProductAnalytics/metricMixing";
import { usePopulationExperiments } from "@/hooks/usePopulationExperiments";
import { useDefinitions } from "@/services/DefinitionsContext";

const MESSAGES = {
  experimentHelp: EXPERIMENT_MEMBERS_HELP,
  experimentMissing:
    "This experiment was deleted or you don't have access to it. Choose another experiment.",
  identifierTypeFix:
    "Choose another experiment or change the identifier types.",
  noPhasesLeft:
    "The phase this Population used was deleted and the experiment has no phases left. Choose another experiment.",
};

function getNoExperimentsMessage({
  datasourceFollowsExperiment,
  hasProjects,
  someAreOutsideProjects,
}: {
  datasourceFollowsExperiment: boolean;
  hasProjects: boolean;
  someAreOutsideProjects: boolean;
}): string {
  const requirement = datasourceFollowsExperiment
    ? "No experiments can be used in this Population. An experiment needs a Data Source, an assignment query, and at least one phase."
    : "No experiments on this Data Source can be used in this Population. An experiment needs at least one phase and an assignment query.";
  if (!someAreOutsideProjects) return requirement;
  const limited = datasourceFollowsExperiment
    ? "they or their Data Source are"
    : "they are";
  if (hasProjects) {
    return `${requirement} Experiments aren't listed when ${limited} outside this Population's Projects.`;
  }
  // Only a new Population chooses its Projects here.
  return `${requirement} Experiments aren't listed when ${limited} limited to certain Projects.${
    datasourceFollowsExperiment
      ? " Choose a Project to see its experiments."
      : ""
  }`;
}

/** `noDatasource` is an experiment no choice of Projects would make usable. */
type ExperimentAvailability = "available" | "outsideProjects" | "noDatasource";

export function useExperimentSource({
  step,
  onChange,
  userIdTypes,
  enabled,
  savedDatasourceId,
  projects,
  onSupportedIdTypesChange,
}: PopulationSourceContext & {
  step: SavedExperimentExposurePopulationStep;
  onChange: (step: SavedExperimentExposurePopulationStep) => void;
  userIdTypes: string[];
  /** Experiments are only fetched for a Population that uses one. */
  enabled: boolean;
}): PopulationSourceEditor {
  const { getDatasourceById } = useDefinitions();
  const selectedExperimentId = step.source.experimentId;
  // Every Project's experiments, since the Population's Projects are chosen
  // here and not by the Project switcher.
  const { experiments, loading, failed, retry } = usePopulationExperiments({
    project: undefined,
    selectedExperimentId,
    enabled,
  });
  const selectedExperiment =
    experiments.find((e) => e.id === selectedExperimentId) ?? null;

  // A saved Population keeps its Data Source. A new one takes its experiment's.
  const datasourceFollowsExperiment = savedDatasourceId === null;
  const getDatasourceId = (experiment: ExperimentInterfaceStringDates) =>
    savedDatasourceId ?? experiment.datasource;
  const getSupportedIdTypes = (experiment: ExperimentInterfaceStringDates) => {
    const datasourceId = getDatasourceId(experiment);
    return getExperimentPopulationUnits(experiment, {
      datasourceId,
      datasource: getDatasourceById(datasourceId),
      units: null,
    });
  };

  const isInProjects = (dependency: { projects?: string[] }) =>
    isResourceAvailableTo(dependency, { projects });
  const getAvailability = (
    experiment: ExperimentInterfaceStringDates,
  ): ExperimentAvailability => {
    const experimentInProjects = isInProjects({
      projects: experiment.project ? [experiment.project] : [],
    });
    if (!datasourceFollowsExperiment) {
      return experimentInProjects ? "available" : "outsideProjects";
    }
    const datasource = getDatasourceById(experiment.datasource);
    if (!datasource) return "noDatasource";
    return experimentInProjects && isInProjects(datasource)
      ? "available"
      : "outsideProjects";
  };
  const offeredExperiments = experiments.filter(
    (e) => e === selectedExperiment || getAvailability(e) === "available",
  );

  function getState(): PopulationSourceState {
    const unchosen = (todo: string) => ({
      status: "unchosen" as const,
      datasourceId: savedDatasourceId,
      todo: [todo],
    });
    if (loading) return unchosen("wait for the experiments to load");
    if (failed) return unchosen("reload the experiments");
    if (!selectedExperimentId) return unchosen("select an experiment");

    const chosen = {
      stepWithSource: {
        type: "experimentExposure" as const,
        step,
        experiment: selectedExperiment,
      },
      projectDependencies: {
        factTables: [],
        experiments: selectedExperiment ? [selectedExperiment] : [],
      },
    };
    if (!selectedExperiment) {
      // Without the experiment a new Population has no Data Source to name.
      return savedDatasourceId === null
        ? unchosen("select another experiment")
        : {
            status: "unreadable",
            datasourceId: savedDatasourceId,
            ...chosen,
            todo: ["select another experiment"],
          };
    }
    const readable = {
      ...chosen,
      datasourceId: getDatasourceId(selectedExperiment),
      supportedIdTypes: getSupportedIdTypes(selectedExperiment),
    };
    const { phase } = step;
    if (phase === DELETED_PHASE) {
      return {
        status: "unfinished",
        ...readable,
        todo: [
          selectedExperiment.phases.length
            ? "choose another phase"
            : "select another experiment",
        ],
      };
    }
    return { status: "complete", ...readable, step: { ...step, phase } };
  }

  function changeStep(changed: SavedExperimentExposurePopulationStep) {
    onChange(changed);
    if (changed.source.experimentId === selectedExperimentId) return;
    const experiment = experiments.find(
      (e) => e.id === changed.source.experimentId,
    );
    onSupportedIdTypesChange(experiment ? getSupportedIdTypes(experiment) : []);
  }

  const followedDatasource =
    datasourceFollowsExperiment && selectedExperiment
      ? getDatasourceById(selectedExperiment.datasource)
      : null;

  const sourceFields = (
    <>
      <ExperimentPopulationFields
        messages={{
          ...MESSAGES,
          noExperiments: getNoExperimentsMessage({
            datasourceFollowsExperiment,
            hasProjects: projects.length > 0,
            someAreOutsideProjects: experiments.some(
              (e) => getAvailability(e) === "outsideProjects",
            ),
          }),
        }}
        step={step}
        unit={userIdTypes[0] ?? null}
        getUnits={getSupportedIdTypes}
        experiments={offeredExperiments}
        loading={loading}
        error={failed}
        onRetry={retry}
        onChange={changeStep}
      />
      {followedDatasource && (
        <Text color="text-mid">Data Source: {followedDatasource.name}</Text>
      )}
    </>
  );

  return { state: getState(), sourceFields, conditionFields: null };
}
