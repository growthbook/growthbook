import { useMemo } from "react";
import type { FeatureInterface } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import type {
  HoldoutInterface,
  MinimalFeatureRevisionInterface,
  RampScheduleInterface,
} from "shared/validators";
import useApi from "@/hooks/useApi";
import { useHoldouts } from "@/hooks/useHoldouts";
import { useRevertRampDetaches } from "@/hooks/useRevertRampDetaches";
import { buildRampDiffs } from "@/components/Reviews/Feature/RevisionDiffUtils";
import type { ReviewRequestView } from "@/components/Notifications/types";
import { splitFeatureRef } from "./utils";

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

// The ramps and schedules publishing the draft starts, changes or removes: no
// field of the draft holds them, so the change set doesn't either.
export function useReviewRampDiffs(view: FeatureReview) {
  const { data, draft } = useReviewFeature(view);
  const { holdoutsMap } = useHoldouts();
  const feature = data?.feature ?? null;
  const rampSchedules = data?.rampSchedules;
  const revertDetaches = useRevertRampDetaches(
    feature?.id ?? "",
    draft,
    rampSchedules,
  );
  return useMemo(
    () =>
      feature && draft
        ? buildRampDiffs({
            feature,
            revision: draft,
            rampSchedules,
            holdoutsMap,
            revertDetaches,
          })
        : [],
    [feature, draft, rampSchedules, holdoutsMap, revertDetaches],
  );
}
