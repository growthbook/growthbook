import type { ReactNode } from "react";
import type { PopulationStepWithSource } from "shared/populations";
import type {
  ExperimentExposurePopulationStep,
  FactTablePopulationStep,
} from "shared/validators";

export type CompletePopulationStep =
  | FactTablePopulationStep
  | ExperimentExposurePopulationStep;

export type ChosenPopulationSource = {
  /** Leaves out what `todo` still asks for. */
  stepWithSource: PopulationStepWithSource;
  projectDependencies: {
    factTables: { name: string; projects?: string[] }[];
    experiments: { name: string; project?: string }[];
  };
  /** Null when what was chosen was deleted or can't be read. The rules say which. */
  supportedIdTypes: string[] | null;
  /** Null while `todo` still asks for something in the source's fields. */
  step: CompletePopulationStep | null;
};

export function hasUnavailableAssignmentQuery(
  chosen: ChosenPopulationSource | null,
): boolean {
  return (
    chosen?.stepWithSource.type === "experimentExposure" &&
    !!chosen.stepWithSource.assignmentQueryUnavailable
  );
}

export type PopulationSourceState = {
  /** Null until the source says which Data Source the Population reads from. */
  datasourceId: string | null;
  /** What Save still needs, phrased to follow each other in a sentence. */
  todo: string[];
  /** Null until a fact table or experiment is chosen and the rules can be checked. */
  chosen: ChosenPopulationSource | null;
};

export type PopulationSourceEditor = {
  state: PopulationSourceState;
  /** Choose what the Population reads. */
  sourceFields: ReactNode;
  /** Narrow down the members. Shown below the identifier types. */
  conditionFields: ReactNode;
};

export type PopulationSourceContext = {
  /** Null for a new Population, whose source decides its Data Source. */
  savedDatasourceId: string | null;
  projects: string[];
  /** Called when another fact table or experiment is chosen. */
  onSupportedIdTypesChange: (supportedIdTypes: string[]) => void;
};
