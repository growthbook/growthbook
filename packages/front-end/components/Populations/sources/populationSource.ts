import type { ComponentType, ReactNode } from "react";
import type { PopulationStepWithSource } from "shared/populations";
import type {
  ApiPopulation,
  ExperimentExposurePopulationStep,
  FactTablePopulationStep,
  PopulationExplorationConfig,
  ProductAnalyticsExploration,
} from "shared/validators";
import type { PopulationSizeEstimate } from "@/components/Populations/populationSizeEstimate";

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

export type PreviewedPopulation = Pick<ApiPopulation, "datasource" | "steps">;

export type PopulationPreviewResultProps = {
  /** The result of the plan's `previewConfig`. */
  exploration: ProductAnalyticsExploration;
  /** The result of the plan's `sizeConfig`; not calculated when it has none. */
  size: PopulationSizeEstimate;
};

// How one Population is previewed: what to query and how to show the result.
export type PopulationPreviewPlan = {
  /** The query the preview runs and refreshes. */
  previewConfig: PopulationExplorationConfig;
  /** A second query for the total, when the preview's result can't give it. */
  sizeConfig: PopulationExplorationConfig | null;
  /** The Fact Table whose columns name the units, when the source has one. */
  unitNamesFactTableId: string | null;
  Result: ComponentType<PopulationPreviewResultProps>;
};
