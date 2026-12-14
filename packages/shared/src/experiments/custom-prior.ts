import type {
  MetricCustomPrior,
  PriorDecision,
  SnapshotPriorSelection,
} from "shared/validators";
import type { ExperimentType } from "shared/types/experiment";

export function selectMetricPrior(
  catalog: MetricCustomPrior,
  context: {
    phaseStart: Date;
    exposureQueryId: string;
    identifierType?: string;
    experimentType: ExperimentType;
  },
  pinned?: PriorDecision,
): SnapshotPriorSelection {
  if (pinned && "skipped" in pinned) return pinned;
  const start = context.phaseStart?.toISOString().slice(0, 10) ?? "";
  const version = pinned
    ? catalog.versions.find((v) => v.effectiveFrom === pinned.version)
    : catalog.versions.reduce<
        MetricCustomPrior["versions"][number] | undefined
      >(
        (latest, v) =>
          v.effectiveFrom <= start &&
          (!latest || v.effectiveFrom > latest.effectiveFrom)
            ? v
            : latest,
        undefined,
      );
  if (!version) return { skipped: "noVersion" };
  if ("withdrawn" in version) return { skipped: "withdrawn" };
  const rules = version.appliesTo;
  if (
    context.experimentType === "multi-armed-bandit" ||
    !(rules?.experimentTypes ?? ["standard"]).includes(
      context.experimentType,
    ) ||
    (rules?.exposureQueryIds &&
      !rules.exposureQueryIds.includes(context.exposureQueryId)) ||
    (rules?.identifierTypes &&
      (!context.identifierType ||
        !rules.identifierTypes.includes(context.identifierType)))
  ) {
    return {
      skipped: "population",
      ...(pinned ? { version: pinned.version } : {}),
    };
  }
  return {
    ...(version.label ? { label: version.label } : {}),
    prior: {
      type: catalog.type,
      version: version.effectiveFrom,
      components: version.components,
      ...(rules?.minUsersPerVariation !== undefined
        ? { minUsersPerVariation: rules.minUsersPerVariation }
        : {}),
      ...(version.maxStandardError !== undefined
        ? { maxStandardError: version.maxStandardError }
        : {}),
    },
  };
}
