import type { Revision } from "shared/enterprise";
import ReviewView, {
  type ReviewMenuAction,
  type ReviewPanel,
} from "./ReviewView";
import { mergedNewestFirst, revertChoice } from "./utils";

// A Saved Group, Constant or Config page's Review & Publish tab: the
// revision's review, with the page's compare and revert tools in its menu.
export default function GenericReviewTab({
  revision,
  allRevisions,
  canRevert,
  revertBlockedReason,
  publishBlockedReason,
  onRevert,
  onCompareRevisions,
  onChange,
  stickyTop,
  panel,
}: {
  revision: Revision;
  allRevisions: Revision[];
  canRevert: boolean;
  revertBlockedReason?: string;
  publishBlockedReason?: string;
  onRevert: (revision: Revision) => void;
  onCompareRevisions?: () => void;
  onChange: () => unknown;
  stickyTop?: number;
  panel?: ReviewPanel;
}) {
  const merged = mergedNewestFirst(allRevisions);
  const isLive = revision.status === "merged" && merged[0]?.id === revision.id;
  const revert = revertChoice({
    isLive,
    isPublished: revision.status === "merged",
    self: revision,
    previousPublished: isLive ? (merged[1] ?? null) : null,
  });
  const menuActions: ReviewMenuAction[] = [
    ...(onCompareRevisions
      ? [{ label: "Compare revisions", onSelect: onCompareRevisions }]
      : []),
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
      gutter="none"
      stickyTop={stickyTop}
      panel={panel}
      menuActions={menuActions}
      publishBlockedReason={publishBlockedReason}
      onChange={onChange}
    />
  );
}
