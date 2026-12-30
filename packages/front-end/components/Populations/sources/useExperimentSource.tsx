import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { isResourceAvailableTo } from "shared/util";
import type { SavedExperimentExposurePopulationStep } from "shared/validators";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import {
  getExperimentSupportedIdTypes,
  resolveExperimentSource,
  type SavedPopulationExperiment,
} from "@/components/Populations/sources/experimentSource";
import {
  hasUnavailableAssignmentQuery,
  type PopulationSourceContext,
  type PopulationSourceEditor,
} from "@/components/Populations/sources/populationSource";
import ExperimentPopulationFields, {
  EXPERIMENT_MEMBERS_HELP,
} from "@/enterprise/components/ProductAnalytics/SideBar/ExperimentPopulationFields";
import { usePopulationExperiments } from "@/hooks/usePopulationExperiments";
import { useDefinitions } from "@/services/DefinitionsContext";

const MESSAGES = {
  experimentHelp: EXPERIMENT_MEMBERS_HELP,
  experimentMissing:
    "This experiment was deleted or you don't have access to it. Choose another experiment.",
  assignmentQueryUnavailable:
    "You can't access this experiment's assignment query, or it was deleted. The saved identifier types stay as they are unless you choose another experiment.",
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
  savedExperiment,
  projects,
  onSupportedIdTypesChange,
}: PopulationSourceContext & {
  step: SavedExperimentExposurePopulationStep;
  onChange: (step: SavedExperimentExposurePopulationStep) => void;
  userIdTypes: string[];
  savedExperiment: SavedPopulationExperiment | null;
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

  const datasources = {
    savedDatasourceId,
    savedExperiment,
    getDatasourceById,
  };
  const datasourceFollowsExperiment = savedDatasourceId === null;
  const getSupportedIdTypes = (experiment: ExperimentInterfaceStringDates) =>
    getExperimentSupportedIdTypes(experiment, datasources);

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

  const state = resolveExperimentSource(step, {
    experiments: loading
      ? { status: "loading" }
      : failed
        ? { status: "failed" }
        : { status: "loaded", selected: selectedExperiment },
    datasources,
  });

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
      {hasUnavailableAssignmentQuery(state.chosen) && (
        <Callout status="info">{MESSAGES.assignmentQueryUnavailable}</Callout>
      )}
      {followedDatasource && (
        <Text color="text-mid">Data Source: {followedDatasource.name}</Text>
      )}
    </>
  );

  return {
    state,
    sourceFields,
    conditionFields: null,
  };
}
