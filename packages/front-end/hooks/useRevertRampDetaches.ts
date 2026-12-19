import { useMemo } from "react";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import { getRevertRampDetachActions } from "shared/util";
import type { RampScheduleInterface } from "shared/validators";
import { useFeatureRevisions } from "@/hooks/useFeatureRevisions";

// An open revert draft also removes the ramps its target predates.
export function useRevertRampDetaches(
  featureId: string,
  revision: FeatureRevisionInterface | null | undefined,
  rampSchedules: RampScheduleInterface[] | undefined,
) {
  const targetVersion =
    revision &&
    revision.status !== "published" &&
    revision.status !== "discarded"
      ? revision.revertedFrom
      : undefined;
  const target = useFeatureRevisions(featureId, [targetVersion]).get(
    targetVersion,
  );
  return useMemo(
    () =>
      target
        ? getRevertRampDetachActions(featureId, target, rampSchedules ?? [])
        : [],
    [featureId, target, rampSchedules],
  );
}
