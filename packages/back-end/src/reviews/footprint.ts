import {
  getDraftAffectedEnvironments,
  liveRevisionFromFeature,
  type RevisionFields,
} from "shared/util";
import type { FeatureInterface } from "shared/types/feature";

// Display only: publish authority is decided by the publish flows.

export function featureDraftEnvironments(
  feature: FeatureInterface,
  draft: Partial<RevisionFields>,
  environmentIds: string[],
): string[] {
  const live = liveRevisionFromFeature(
    { version: feature.version, defaultValue: feature.defaultValue, rules: [] },
    feature,
  );
  const affected = getDraftAffectedEnvironments(
    {
      ...live,
      ...Object.fromEntries(
        Object.entries(draft).filter(([, v]) => v !== undefined),
      ),
    },
    live,
    environmentIds,
  );
  return affected === "all"
    ? environmentIds
    : environmentIds.filter((env) => affected.includes(env));
}
