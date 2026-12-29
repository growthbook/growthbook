import {
  ExperimentInterface,
  ExperimentInterfaceStringDates,
} from "shared/types/experiment";
import { HoldoutInterface } from "../validators/holdout";

export const MAX_HOLDOUT_SIZE = 0.5;

export const DEFAULT_HOLDOUT_SIZE = 0.05;

// What the SDK payload's `$holdout:<id>` rule hashes with. The REST API reports
// the same value, so both read it from here.
export const HOLDOUT_HASH_VERSION = 2;

/**
 * Enabled environment ids from a holdout-style environment map. Accepts both the
 * internal `environmentSettings` shape and the REST `environments` shape since
 * both expose `enabled`. Pass `allowedEnvs` to drop ids that no longer exist in
 * the org (e.g. a deleted environment still lingering in stored settings).
 */
export function getEnabledHoldoutEnvironments(
  environmentSettings:
    | Record<string, { enabled?: boolean } | undefined>
    | undefined
    | null,
  allowedEnvs?: string[],
): string[] {
  if (!environmentSettings) return [];
  const allowed = allowedEnvs ? new Set(allowedEnvs) : null;
  return Object.keys(environmentSettings).filter(
    (env) =>
      environmentSettings[env]?.enabled && (!allowed || allowed.has(env)),
  );
}

// A scheduled Holdout counts too: it changes status without another check.
export function isHoldoutLive(
  holdout: { nextScheduledStatusUpdate?: unknown },
  isRunning: boolean,
): boolean {
  return isRunning || !!holdout.nextScheduledStatusUpdate;
}

export type HoldoutSizes = {
  holdoutSize: number;
  measurementSize: number;
};

// The SDK buckets the first variation into [0, coverage × w0] and the second
// into [w0, w0 + coverage × w1], so these weights give the holdout group and
// the measurement group exactly their sizes without overlapping.
export function holdoutSizesToPhase({
  holdoutSize,
  measurementSize,
}: HoldoutSizes): { coverage: number; variationWeights: number[] } {
  const coverage = holdoutSize + measurementSize;
  if (coverage <= 0) return { coverage: 0, variationWeights: [0.5, 0.5] };
  const holdoutWeight = holdoutSize / coverage;
  return { coverage, variationWeights: [holdoutWeight, 1 - holdoutWeight] };
}

// Multiplying coverage by a weight leaves float error, which rounding to this
// many decimal places drops.
const HOLDOUT_SIZE_DECIMALS = 10;

export function getHoldoutSizes(
  phase: { coverage: number; variationWeights?: number[] } | undefined,
): HoldoutSizes {
  const coverage = phase?.coverage ?? 0;
  const [holdoutWeight = 0.5, measurementWeight = 0.5] =
    phase?.variationWeights ?? [];
  const round = (size: number) => +size.toFixed(HOLDOUT_SIZE_DECIMALS);
  return {
    holdoutSize: round(coverage * holdoutWeight),
    measurementSize: round(coverage * measurementWeight),
  };
}

// A size a caller sends can differ from the stored one by float error.
const HOLDOUT_SIZE_TOLERANCE = 1e-9;

export function isSameHoldoutSizes(a: HoldoutSizes, b: HoldoutSizes): boolean {
  return (
    Math.abs(a.holdoutSize - b.holdoutSize) < HOLDOUT_SIZE_TOLERANCE &&
    Math.abs(a.measurementSize - b.measurementSize) < HOLDOUT_SIZE_TOLERANCE
  );
}

export type HoldoutSizesError = {
  message: string;
  fields: (keyof HoldoutSizes)[];
};

export function getHoldoutSizesError({
  holdoutSize,
  measurementSize,
}: HoldoutSizes): HoldoutSizesError | null {
  if (!(holdoutSize > 0)) {
    return {
      message: "The holdout size must be greater than 0.",
      fields: ["holdoutSize"],
    };
  }
  if (holdoutSize > MAX_HOLDOUT_SIZE + HOLDOUT_SIZE_TOLERANCE) {
    return {
      message: `The holdout size cannot be more than ${MAX_HOLDOUT_SIZE * 100}% of traffic.`,
      fields: ["holdoutSize"],
    };
  }
  if (!(measurementSize > 0)) {
    return {
      message: "The measurement group size must be greater than 0.",
      fields: ["measurementSize"],
    };
  }
  if (holdoutSize + measurementSize > 1 + HOLDOUT_SIZE_TOLERANCE) {
    return {
      message:
        "The holdout size and measurement group size together cannot be more than 100% of traffic.",
      fields: ["holdoutSize", "measurementSize"],
    };
  }
  return null;
}

export const holdoutStage = [
  "draft",
  "running",
  "analysis-period",
  "stopped",
] as const;
export type HoldoutStage = (typeof holdoutStage)[number];

export function getHoldoutStage(
  holdout:
    | Pick<HoldoutInterface, "analysisStartDate">
    | { analysisStartDate?: string | null },
  exp:
    | Pick<ExperimentInterface, "status">
    | Pick<ExperimentInterfaceStringDates, "status">,
): HoldoutStage {
  if (exp.status === "draft") return "draft";
  if (exp.status === "stopped") return "stopped";
  return holdout.analysisStartDate ? "analysis-period" : "running";
}

export function getAllowedHoldoutStageSources(
  targetStage: HoldoutStage,
): HoldoutStage[] {
  switch (targetStage) {
    case "draft":
      return [];
    case "running":
      return ["draft"];
    case "analysis-period":
      return ["running"];
    case "stopped":
      return ["running", "analysis-period"];
    default:
      targetStage satisfies never;
      return [];
  }
}

export function isHoldoutStageTransitionAllowed(
  currentStage: HoldoutStage,
  targetStage: HoldoutStage,
): boolean {
  return getAllowedHoldoutStageSources(targetStage).includes(currentStage);
}

type HoldoutLinkBlocker =
  | {
      reason: "different-holdout";
      featureHoldoutId: string;
      experimentHoldoutId: string;
    }
  | { reason: "holdout-unavailable"; featureHoldoutId: string }
  | { reason: "not-draft"; featureHoldoutId: string }
  | { reason: "has-linked-changes"; featureHoldoutId: string }
  | { reason: "not-in-holdout"; experimentHoldoutId: string };

// A holdout with no projects is available everywhere.
export function isHoldoutAvailableForProject(
  holdout: { projects: string[] },
  project: string | undefined,
): boolean {
  return (
    holdout.projects.length === 0 ||
    (!!project && holdout.projects.includes(project))
  );
}

// A flag in a holdout pulls a holdout-free experiment into it, which only a
// draft with nothing else linked may do.
export function getHoldoutLinkBlocker({
  featureId,
  featureHoldoutId,
  featureHoldoutProjects,
  experiment,
}: {
  featureId: string;
  featureHoldoutId: string | null | undefined;
  featureHoldoutProjects?: string[] | null;
  experiment: Pick<
    ExperimentInterface,
    | "holdoutId"
    | "project"
    | "status"
    | "linkedFeatures"
    | "hasURLRedirects"
    | "hasVisualChangesets"
  >;
}): HoldoutLinkBlocker | null {
  const experimentHoldoutId = experiment.holdoutId || null;
  if (!featureHoldoutId) {
    return experimentHoldoutId
      ? { reason: "not-in-holdout", experimentHoldoutId }
      : null;
  }
  if (experimentHoldoutId) {
    return experimentHoldoutId === featureHoldoutId
      ? null
      : { reason: "different-holdout", featureHoldoutId, experimentHoldoutId };
  }
  if (
    featureHoldoutProjects &&
    !isHoldoutAvailableForProject(
      { projects: featureHoldoutProjects },
      experiment.project,
    )
  ) {
    return { reason: "holdout-unavailable", featureHoldoutId };
  }
  if (experiment.status !== "draft") {
    return { reason: "not-draft", featureHoldoutId };
  }
  // Self-links never count: linkedFeatures is deliberately sticky, so a
  // discarded draft on this same flag leaves one behind.
  const hasOtherLinkedChanges =
    (experiment.linkedFeatures?.some((id) => id !== featureId) ?? false) ||
    !!experiment.hasURLRedirects ||
    !!experiment.hasVisualChangesets;
  return hasOtherLinkedChanges
    ? { reason: "has-linked-changes", featureHoldoutId }
    : null;
}
