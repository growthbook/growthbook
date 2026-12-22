import type { ReactNode } from "react";
import type { PopulationStepWithSource } from "shared/populations";
import type {
  ExperimentExposurePopulationStep,
  FactTablePopulationStep,
} from "shared/validators";

/** A step that can be previewed and saved as it is. */
export type CompletePopulationStep =
  | FactTablePopulationStep
  | ExperimentExposurePopulationStep;

/** A fact table or experiment was chosen, so the server's rules can be checked. */
type ChosenSource = {
  datasourceId: string;
  /** Leaves out what `todo` still asks for. */
  stepWithSource: PopulationStepWithSource;
  projectDependencies: {
    factTables: { name: string; projects?: string[] }[];
    experiments: { name: string; project?: string }[];
  };
};

type ReadableSource = ChosenSource & { supportedIdTypes: string[] };

type UnchosenSource = {
  status: "unchosen";
  /** Null until the source says which Data Source the Population reads from. */
  datasourceId: string | null;
  todo: string[];
};
/** What was chosen was deleted or can't be read. The rules say which. */
type UnreadableSource = ChosenSource & { status: "unreadable"; todo: string[] };
type UnfinishedSource = ReadableSource & {
  status: "unfinished";
  todo: string[];
};
type CompleteSource = ReadableSource & {
  status: "complete";
  step: CompletePopulationStep;
};

/** `todo` lists what Save still needs, phrased to follow each other in a sentence. */
export type PopulationSourceState =
  | UnchosenSource
  | UnreadableSource
  | UnfinishedSource
  | CompleteSource;

/** What the editor checks and shows for a source, whatever its status. */
export type PopulationSourceChecks = {
  /** Null until there is something to check the rules against. */
  chosen: ChosenSource | null;
  /** Null until what the source reads is chosen and loaded. */
  supportedIdTypes: string[] | null;
  todo: string[];
  /** Null until the source's fields are finished. */
  step: CompletePopulationStep | null;
};

const checksOfUnchosen = (source: UnchosenSource): PopulationSourceChecks => ({
  chosen: null,
  supportedIdTypes: null,
  todo: source.todo,
  step: null,
});
const checksOfUnreadable = (
  source: UnreadableSource,
): PopulationSourceChecks => ({
  chosen: source,
  supportedIdTypes: null,
  todo: source.todo,
  step: null,
});
const checksOfUnfinished = (
  source: UnfinishedSource,
): PopulationSourceChecks => ({
  chosen: source,
  supportedIdTypes: source.supportedIdTypes,
  todo: source.todo,
  step: null,
});
const checksOfComplete = (source: CompleteSource): PopulationSourceChecks => ({
  chosen: source,
  supportedIdTypes: source.supportedIdTypes,
  todo: [],
  step: source.step,
});

export function getPopulationSourceChecks(
  state: PopulationSourceState,
): PopulationSourceChecks {
  switch (state.status) {
    case "unchosen":
      return checksOfUnchosen(state);
    case "unreadable":
      return checksOfUnreadable(state);
    case "unfinished":
      return checksOfUnfinished(state);
    case "complete":
      return checksOfComplete(state);
  }
}

export type PopulationSourceEditor = {
  state: PopulationSourceState;
  /** Choose what the Population reads. */
  sourceFields: ReactNode;
  /** Narrow down the members. Shown below the identifier types. */
  conditionFields: ReactNode;
};

/** What every source needs from the Population being edited. */
export type PopulationSourceContext = {
  /** Null for a new Population, whose source decides its Data Source. */
  savedDatasourceId: string | null;
  projects: string[];
  /** Called when another fact table or experiment is chosen. */
  onSupportedIdTypesChange: (supportedIdTypes: string[]) => void;
};
