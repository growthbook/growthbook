import { getRevisionNumberById, type Revision } from "shared/enterprise";
import { isActiveDraftStatus } from "shared/validators";
import ReviewView, { type ReviewStateAction } from "./ReviewView";
import { mergedNewestFirst, revertChoice } from "./utils";

export default function GenericReviewTab({
  revision,
  allRevisions,
  canRevert,
  revertBlockedReason,
  publishBlockedReason,
  onRevert,
  onSelectRevision,
  onChange,
  stickyTop,
}: {
  revision: Revision;
  allRevisions: Revision[];
  canRevert: boolean;
  revertBlockedReason?: string;
  publishBlockedReason?: string;
  onRevert: (revision: Revision) => void;
  onSelectRevision: (revision: Revision) => void;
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
  const numbers = getRevisionNumberById(allRevisions);
  const otherDrafts = allRevisions
    .flatMap((r) => {
      const { status } = r;
      if (r.id === revision.id || status === "merged") return [];
      if (!isActiveDraftStatus(status)) return [];
      const version = numbers.get(r.id) ?? 0;
      return {
        key: r.id,
        version,
        title: r.title,
        badge: { version, status },
        onNavigate: () => onSelectRevision(r),
      };
    })
    .sort((a, b) => b.version - a.version);
  return (
    <ReviewView
      engine="generic"
      refKey={revision.id}
      stickyTop={stickyTop}
      stateActions={stateActions}
      publishBlockedReason={publishBlockedReason}
      otherDrafts={otherDrafts}
      onChange={onChange}
    />
  );
}
