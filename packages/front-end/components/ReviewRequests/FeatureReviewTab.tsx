import { useState } from "react";
import { NO_ENVIRONMENT_BINDING } from "shared/permissions";
import type { FeatureInterface } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import {
  isActiveDraftStatus,
  type MinimalFeatureRevisionInterface,
  type RampScheduleInterface,
} from "shared/validators";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useFeatureRevisions } from "@/hooks/useFeatureRevisions";
import RevertModal from "@/components/Reviews/Feature/RevertModal";
import { useResolveNotificationsAbout } from "@/components/Notifications/useResolveNotificationsAbout";
import ReviewView, { type ReviewStateAction } from "./ReviewView";
import { previousPublishedFeatureVersion, revertChoice } from "./utils";

export default function FeatureReviewTab({
  feature,
  revision,
  revisionList,
  rampSchedules,
  mutate,
  setVersion,
  stickyTop,
}: {
  feature: FeatureInterface;
  revision: FeatureRevisionInterface;
  revisionList: MinimalFeatureRevisionInterface[];
  rampSchedules: RampScheduleInterface[];
  mutate: () => void;
  setVersion: (version: number) => void;
  stickyTop?: number;
}) {
  const permissionsUtil = usePermissionsUtil();
  const [revertOpen, setRevertOpen] = useState(false);
  useResolveNotificationsAbout({
    type: "feature",
    id: feature.id,
    version: revision.version,
  });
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

  const stateActions: ReviewStateAction[] = [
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
        stateActions={stateActions}
        otherDrafts={revisionList
          .filter(
            (r) =>
              isActiveDraftStatus(r.status) && r.version !== revision.version,
          )
          .sort((a, b) => b.version - a.version)
          .map((r) => ({
            key: String(r.version),
            version: r.version,
            title: r.title,
            badge: { version: r.version, status: r.status },
            onNavigate: () => setVersion(r.version),
          }))}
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
