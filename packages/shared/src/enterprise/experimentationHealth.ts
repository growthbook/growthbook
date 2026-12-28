// Import the specific validator files, NOT the shared/validators barrel (see
// experimentQualityScore.ts for the module-initialization cycle it causes).
import { ExperimentationHealthSettingsInterface } from "../validators/experimentation-health";
import {
  ExperimentQualityConfigBody,
  ExperimentQualitySectionKey,
  experimentQualitySectionKeys,
} from "../validators/experiment-quality-score";
import {
  ResolvedExperimentQualityScoreSettings,
  resolveExperimentQualityScoreSettings,
} from "./experimentQualityScore";

// Inheritance: a Project record's fields and overridden sections win;
// everything else comes from the organization default, then the built-ins
type HealthRecord = Partial<
  Pick<ExperimentationHealthSettingsInterface, "quality">
>;

export interface ResolvedQualityScope {
  enabled: boolean;
  // undefined = the built-in default checks
  config?: ExperimentQualityConfigBody;
  // Which fields the Project record sets itself rather than inheriting
  overridden: { enabled: boolean; config: boolean };
}

// Quality scoring is off unless the org or Project record turns it on
export function resolveQualityScope(
  orgRecord?: HealthRecord | null,
  projectRecord?: HealthRecord | null,
): ResolvedQualityScope {
  const org = orgRecord?.quality;
  const project = projectRecord?.quality;
  return {
    enabled: project?.enabled ?? org?.enabled ?? false,
    config: mergeQualityConfig(org?.config, project?.config),
    overridden: {
      enabled: project?.enabled !== undefined,
      config: project?.config !== undefined,
    },
  };
}

// A section's on/off value is stored only when a Project overrides it
const isSectionOverridden = (
  config: ExperimentQualityConfigBody,
  key: ExperimentQualitySectionKey,
) =>
  (key === "ai" ? config.aiChecksEnabled : config.sections?.[key]?.enabled) !==
  undefined;

// What a Project record overrides; anything else follows the organization default
export function getQualityOverrides(config?: ExperimentQualityConfigBody): {
  sections: ExperimentQualitySectionKey[];
  weights: boolean;
} {
  if (!config) return { sections: [], weights: false };
  return {
    sections: experimentQualitySectionKeys.filter((k) =>
      isSectionOverridden(config, k),
    ),
    weights: experimentQualitySectionKeys.some(
      (k) => config.sections?.[k]?.weight !== undefined,
    ),
  };
}

// The organization default with a Project's overridden sections and weights on top
export function mergeQualityConfig(
  org?: ExperimentQualityConfigBody,
  project?: ExperimentQualityConfigBody,
): ExperimentQualityConfigBody | undefined {
  if (!project) return org;
  return {
    aiChecksEnabled: project.aiChecksEnabled ?? org?.aiChecksEnabled,
    sections: Object.fromEntries(
      experimentQualitySectionKeys.map((k) => [
        k,
        { ...org?.sections?.[k], ...project.sections?.[k] },
      ]),
    ),
    checks: { ...org?.checks, ...project.checks },
    customAiChecks: project.customAiChecks ?? org?.customAiChecks,
  };
}

/**
 * The settings that score an experiment, or null when quality scoring is
 * off for its scope. With org AI off, AI checks are dropped so their share
 * goes to the other checks instead of staying pending.
 */
export function resolveExperimentQualitySettings({
  orgRecord,
  projectRecord,
  aiEnabled,
}: {
  orgRecord?: HealthRecord | null;
  projectRecord?: HealthRecord | null;
  aiEnabled: boolean;
}): ResolvedExperimentQualityScoreSettings | null {
  const { enabled, config } = resolveQualityScope(orgRecord, projectRecord);
  if (!enabled) return null;
  return resolveExperimentQualityScoreSettings(
    aiEnabled ? config : { ...config, aiChecksEnabled: false },
  );
}

// Matches where the Strong band starts
export const DEFAULT_QUALITY_THRESHOLD = 80;

// The score that counts as good quality, set on the organization default only
export function getQualityThreshold(orgRecord?: HealthRecord | null): number {
  return orgRecord?.quality?.threshold ?? DEFAULT_QUALITY_THRESHOLD;
}

// How many settings a record customizes (for "N settings customized")
export function countHealthOverrides(record?: HealthRecord | null): number {
  if (!record) return 0;
  const { enabled, config } = record.quality ?? {};
  return [enabled, config].filter((v) => v !== undefined).length;
}
