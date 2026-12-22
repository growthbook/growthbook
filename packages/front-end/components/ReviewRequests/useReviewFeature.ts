import { useMemo } from "react";
import { environmentsReachedByDraft } from "shared/util";
import type { FeatureInterface } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import type {
  HoldoutInterface,
  MinimalFeatureRevisionInterface,
  RampScheduleInterface,
} from "shared/validators";
import useApi from "@/hooks/useApi";
import { isHoldoutEnabledAnyEnv } from "@/hooks/useHoldouts";
import { useFeatureRevisions } from "@/hooks/useFeatureRevisions";
import { useEnvironments } from "@/services/features";
import { useRevertRampDetaches } from "@/hooks/useRevertRampDetaches";
import { buildRampDiffs } from "@/components/Reviews/Feature/RevisionDiffUtils";
import type { ReviewRequestView } from "@/components/Notifications/types";
import { featureReviewSides } from "./ruleDiff";
import { isClosed, splitFeatureRef } from "./utils";

type FeaturePageResponse = {
  feature: FeatureInterface | null;
  revisionList: MinimalFeatureRevisionInterface[];
  revisions: FeatureRevisionInterface[];
  experiments?: ExperimentInterfaceStringDates[];
  rampSchedules?: RampScheduleInterface[];
  holdout?: HoldoutInterface;
};

type FeatureReview = Pick<ReviewRequestView, "engine" | "ref">;

// The reviewed draft and its Feature Flag, as the flag's own page loads them.
export function useReviewFeature(view: FeatureReview) {
  const isFeature = view.engine === "feature";
  const { featureId, version } = splitFeatureRef(view.ref);
  const { data, error, mutate } = useApi<FeaturePageResponse>(
    `/feature/${encodeURIComponent(featureId)}?v=${version}`,
    { shouldRun: () => isFeature },
  );
  return {
    featureId,
    version,
    data,
    error,
    mutate,
    draft: data?.revisions.find((r) => r.version === version),
  };
}

export function useFeatureSides(view: ReviewRequestView) {
  const { featureId, data, error, draft } = useReviewFeature(view);
  const allEnvironments = useEnvironments();
  const closed = isClosed(view);
  const baseVersion = view.versions.base;
  const pastRevisions = useFeatureRevisions(featureId, [
    view.engine === "feature" ? baseVersion : null,
  ]);
  const base =
    baseVersion === null
      ? null
      : (data?.revisions.find((r) => r.version === baseVersion) ??
        pastRevisions.get(baseVersion) ??
        null);
  const loading =
    !data ||
    (baseVersion !== null && !base && pastRevisions.isLoading(baseVersion));
  const baseMissing =
    baseVersion !== null && !base && pastRevisions.isUnavailable(baseVersion);
  return useMemo(() => {
    if (!data && error) return { error: error.message } as const;
    if (!data || loading) return { loading: true } as const;
    const { feature } = data;
    if (!feature || !draft)
      return { error: "This revision is no longer available." } as const;
    if (baseMissing)
      return {
        error: `Could not load revision ${baseVersion}, which this one changes.`,
      } as const;
    const experiments = new Map((data.experiments ?? []).map((e) => [e.id, e]));
    const reached = new Set(
      environmentsReachedByDraft(allEnvironments, feature, draft).map(
        (e) => e.id,
      ),
    );
    const sides = featureReviewSides({
      closed,
      feature,
      draft,
      base,
      live: closed
        ? null
        : (data.revisions.find((r) => r.version === feature.version) ??
          (baseVersion === feature.version ? base : null)),
      environmentIds: [...reached],
    });
    // One the draft turns on or off shows, reached or not: publishing writes it.
    const envIds = allEnvironments
      .map((e) => e.id)
      .filter(
        (env) =>
          reached.has(env) ||
          sides.before.enabled(env) !== sides.after.enabled(env),
      );
    return {
      feature,
      sides,
      envIds,
      experiments,
      holdoutOffset: isHoldoutEnabledAnyEnv(data.holdout, envIds) ? 1 : 0,
      startsOnPublish: new Map(
        closed
          ? []
          : (draft.experimentActions ?? [])
              .filter(
                (a) => experiments.get(a.experimentId)?.status === "draft",
              )
              .map((a) => [
                a.experimentId,
                { skipChecklist: !!a.skipChecklist },
              ]),
      ),
    } as const;
  }, [
    data,
    error,
    loading,
    baseMissing,
    draft,
    base,
    baseVersion,
    closed,
    allEnvironments,
  ]);
}

// The ramps and schedules publishing the draft starts, changes or removes: no
// field of the draft holds them, so the change set doesn't either.
export function useReviewRampDiffs(view: ReviewRequestView) {
  const { data, draft } = useReviewFeature(view);
  const loaded = useFeatureSides(view);
  const { sides, holdoutOffset } = loaded;
  const feature = data?.feature ?? null;
  const rampSchedules = data?.rampSchedules;
  const revertDetaches = useRevertRampDetaches(
    feature?.id ?? "",
    draft,
    rampSchedules,
  );
  return useMemo(
    () =>
      feature && draft && sides
        ? buildRampDiffs({
            feature,
            // Numbered as the rule cards number them.
            revision: { ...draft, rules: sides.after.rules },
            firstRuleNumber: holdoutOffset + 1,
            rampSchedules,
            revertDetaches,
          })
        : [],
    [feature, draft, rampSchedules, sides, holdoutOffset, revertDetaches],
  );
}
