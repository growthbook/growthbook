import { useState } from "react";
import { NO_ENVIRONMENT_BINDING } from "shared/permissions";
import type { FeatureInterface } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type {
  MinimalFeatureRevisionInterface,
  RampScheduleInterface,
} from "shared/validators";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useFeatureRevisions } from "@/hooks/useFeatureRevisions";
import RevertModal from "@/components/Reviews/Feature/RevertModal";
import ReviewView, {
  type ReviewMenuAction,
  type ReviewPanel,
} from "./ReviewView";
import { previousPublishedFeatureVersion, revertChoice } from "./utils";

// The Feature Flag page's Review & Publish tab: the revision's review, with
// the page's compare and revert tools in its menu.
export default function FeatureReviewTab({
  feature,
  revision,
  revisionList,
  rampSchedules,
  mutate,
  setVersion,
  onCompareRevisions,
  stickyTop,
  panel,
}: {
  feature: FeatureInterface;
  revision: FeatureRevisionInterface;
  revisionList: MinimalFeatureRevisionInterface[];
  rampSchedules: RampScheduleInterface[];
  mutate: () => void;
  setVersion: (version: number) => void;
  onCompareRevisions?: () => void;
  stickyTop?: number;
  panel?: ReviewPanel;
}) {
  const permissionsUtil = usePermissionsUtil();
  const [revertOpen, setRevertOpen] = useState(false);
  const isLive = revision.version === feature.version;
  const previousVersion = isLive
    ? previousPublishedFeatureVersion(revisionList, feature.version)
    : null;
  const previous = useFeatureRevisions(feature.id, [previousVersion]).get(
    previousVersion,
  );
  const revert = revertChoice({
    isLive,
    isPublished: revision.status === "published",
    self: revision,
    previousPublished: previous ?? null,
  });
  // Revert authority alone offers it; draft authority proposes one.
  const canRevert =
    permissionsUtil.canEditFeatureDrafts(feature) ||
    permissionsUtil.canRevertFeature(feature, NO_ENVIRONMENT_BINDING);

  const menuActions: ReviewMenuAction[] = [
    ...(onCompareRevisions
      ? [{ label: "Compare revisions", onSelect: onCompareRevisions }]
      : []),
    ...(revert && canRevert
      ? [
          {
            label: revert.label,
            onSelect: () => setRevertOpen(true),
            color: "red" as const,
          },
        ]
      : []),
  ];

  return (
    <>
      <ReviewView
        engine="feature"
        refKey={`${feature.id}:${revision.version}`}
        stickyTop={stickyTop}
        panel={panel}
        menuActions={menuActions}
        onChange={mutate}
      />
      {revertOpen && revert && (
        <RevertModal
          feature={feature}
          revision={revert.target}
          revisionList={revisionList}
          rampSchedules={rampSchedules}
          close={() => setRevertOpen(false)}
          mutate={mutate}
          setVersion={setVersion}
        />
      )}
    </>
  );
}
