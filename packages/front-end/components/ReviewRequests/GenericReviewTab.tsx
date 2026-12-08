import type { Revision } from "shared/enterprise";
import ReviewView, { type ReviewStateAction } from "./ReviewView";
import { mergedNewestFirst, revertChoice } from "./utils";

export default function GenericReviewTab({
  revision,
  allRevisions,
  canRevert,
  revertBlockedReason,
  publishBlockedReason,
  onRevert,
  onChange,
  stickyTop,
}: {
  revision: Revision;
  allRevisions: Revision[];
  canRevert: boolean;
  revertBlockedReason?: string;
  publishBlockedReason?: string;
  onRevert: (revision: Revision) => void;
  onChange: () => unknown;
  stickyTop?: number;
}) {
  const merged = mergedNewestFirst(allRevisions);
  const isLive = revision.status === "merged" && merged[0]?.id === revision.id;
  const revert = revertChoice({
    isLive,
    isPublished: revision.status === "merged",
    self: revision,
    previousPublished: isLive ? (merged[1] ?? null) : null,
  });
  const stateActions: ReviewStateAction[] = [
    ...(revert && canRevert
      ? [
          {
            label: revert.label,
            onSelect: () => onRevert(revert.target),
            color: "red" as const,
            disabledReason: revertBlockedReason,
          },
        ]
      : []),
  ];
  return (
    <ReviewView
      engine="generic"
      refKey={revision.id}
      stickyTop={stickyTop}
      stateActions={stateActions}
      publishBlockedReason={publishBlockedReason}
      onChange={onChange}
    />
  );
}
