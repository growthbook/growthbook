import {
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Box, Flex } from "@radix-ui/themes";
import {
  Revision,
  checkMergeConflicts,
  getRevisionUpdatableFields,
  applyTopLevelPatchOps,
  isUserBlockedFromApproving,
  isAutopublishOnApprovalEnabled,
  entityProjects,
  reviewCoverageProjects,
  isScheduledPublishPending,
  isScheduledPublishLockActive,
  findPublishLockingScheduledRevision,
  entityPublishFootprint,
  entityReviewFootprint,
  isInReviewCycle,
  standingReviews,
} from "shared/enterprise";
import { serveFootprint } from "shared/permissions";
import {
  eventUserLabel,
  revisionActor,
  type RevisionStatus,
} from "shared/validators";
import type { PublishGovernanceResult } from "shared/util";
import {
  isArchiveTransition,
  isPureArchiveRevision,
  proposedArchivedValue,
} from "shared/util";
import { datetime } from "shared/dates";
import { PiCaretDownBold, PiGitMergeBold, PiLockSimple } from "react-icons/pi";
import { useUser } from "@/services/UserContext";
import { useEnvironments } from "@/services/features";
import { useAuth } from "@/services/auth";
import useURLHash from "@/hooks/useURLHash";
import Button from "@/ui/Button";
import Text from "@/ui/Text";
import Heading from "@/ui/Heading";
import Callout from "@/ui/Callout";
import ErrorDisplay from "@/ui/ErrorDisplay";
import { ApiCallError, getErrorDetails } from "@/services/apiCallError";
import Checkbox from "@/ui/Checkbox";
import HelperText from "@/ui/HelperText";
import PermissionBlocker from "@/ui/PermissionBlocker";
import {
  DropdownMenu,
  DropdownMenuGroup,
  DropdownMenuItem,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import DiscardDraftModal from "@/components/Reviews/DiscardDraftModal";
import EventUser from "@/components/Avatar/EventUser";
import OverflowText from "@/components/Experiment/TabbedPage/OverflowText";
import CommentComposer from "@/components/Comments/CommentComposer";
import ReviewCommentPopover from "@/components/Reviews/ReviewCommentPopover";
import { useRefreshNotifications } from "@/components/Notifications/useRefreshNotifications";
import { useResolveNotificationsAbout } from "@/components/Notifications/useResolveNotificationsAbout";
import ApprovalStatusBand, {
  type ReviewTodoSummary,
} from "@/components/Reviews/ApprovalStatusBand";
import DivergenceNotice from "@/components/Reviews/DivergenceNotice";
import { useApprovalCoverage } from "@/components/Reviews/useApprovalCoverage";
import {
  PersonRow,
  ReviewerVerdictIcon,
} from "@/components/Reviews/ReviewPeople";
import {
  RevisionLike,
  revisionStatusColor,
  revisionStatusIcon,
  revisionStatusLabel,
} from "@/components/Reviews/RevisionStatusBadge";
import { getReviewAndPublishState } from "@/components/Reviews/reviewAndPublishState";
import {
  buildAnchoredCommentMapFromReviews,
  REVIEW_SUBTAB_EVENT,
} from "@/components/Reviews/diffCommentRefs";
import { DiffCommentsProps } from "@/components/Reviews/Feature/RevisionDiffUtils";
import RevisionTimeline, {
  REVIEW_ACTIVITY_ACTIONS,
} from "@/components/Reviews/RevisionTimeline";
import ScheduledPublishControl from "@/components/Reviews/ScheduledPublishControl";
import ReviewHeader from "@/components/Reviews/ReviewHeader";
import { RevisionDiffContent } from "@/components/Reviews/RevisionDiffContent";
import RevisionDescription from "@/components/Reviews/RevisionDescription";
import { mergedNewestFirst } from "@/components/ReviewRequests/utils";
import {
  useRevisionBehindLive,
  useRevisionDiff,
  RevisionDiffConfig,
} from "./useRevisionDiff";
import { RevisionDiff } from "./RevisionDiff";
import { revisionTimelineLogs } from "./revisionTimelineLogs";
import { draftLandedState } from "./revisionUtils";
import FixRevisionConflictsModal from "./FixRevisionConflictsModal";

// Sub-views of the review surface: "overview" is the conversation-first view
// (human-readable changes + review activity), "changes" is the diff-first
// view (JSON diffs with inline comments + the full edit timeline).
type ReviewSubTab = "overview" | "changes";

// Statuses where the revision is an editable draft moving through the
// review/publish lifecycle (vs. terminal merged/discarded).
const ACTIVE_STATUSES = [
  "draft",
  "pending-review",
  "approved",
  "changes-requested",
] as const;

// The feature state machine types `status` against the feature-revision
// union; the active statuses are identical across both systems, and the
// terminal "merged" maps onto "published".
function toBadgeStatus(status: Revision["status"]): RevisionStatus {
  return status === "merged" ? "published" : status;
}

// Drop top-level null/undefined keys. The backend stores revision snapshots via
// each entity's `buildSnapshot`, which strips nullish optional fields — so a
// stored snapshot has no key for e.g. an unset `project`, while the live entity
// still carries it as `null`. Normalizing both sides the same way keeps the
// divergence comparison symmetric (see the drift diff below).
// The 40px header band shared by the actions column and the revision-description
// card — one source of truth for the px/border/min-height styling.
function CardHeader({
  children,
  background,
  gap,
}: {
  children: ReactNode;
  background?: string;
  gap?: "1" | "2" | "3" | "4";
}) {
  return (
    <Flex
      align="center"
      gap={gap}
      px="4"
      style={{
        background,
        borderBottom: "1px solid var(--gray-a4)",
        minHeight: 40,
      }}
    >
      {children}
    </Flex>
  );
}

export interface ReviewAndPublishTabProps<T> {
  // The revision selected in the page header's revision dropdown. Null when
  // viewing the live state.
  revision: Revision | null;
  allRevisions: Revision[];
  // The live entity (merge target).
  currentState: T;
  diffConfig: RevisionDiffConfig<T>;
  // Entity display name + noun for the Changes-tab Copy-as exports
  // (e.g. "Checkout users" / "saved group").
  entityName?: string;
  entityNoun?: string;
  // Per-revision approval gate (caller applies org settings + e.g. the
  // metadata-only shortcut).
  requiresApproval: boolean;
  // The caller already resolves these for `requiresApproval`.
  reviewRules?: { requiredApproverTeams?: string[] }[];
  // The viewer can edit the underlying entity (manage drafts / review).
  canEditEntity: boolean;
  // Reverting is its own authority, so a revert-only role holds no edit rights.
  // Defaults to canEditEntity for callers that don't distinguish them.
  canRevertEntity?: boolean;
  // Revert authority over the environments a landed restore touches. Proposing a
  // revert is project-scoped; landing one is not. Defaults to `canRevertEntity`
  // for entities with no environment footprint.
  canLandRevertEntity?: boolean;
  // Delete authority in the entity's PROJECT. Enough to stage an archive as a
  // draft, which publishes nothing.
  canDeleteEntity?: boolean;
  // Delete authority over the environments an archive takes out of service. A
  // draft that archives LANDS everywhere the entity serves, so the
  // project-scoped atom above must not decide it. Defaults to
  // `canDeleteEntity` for entities with no environment footprint (Saved
  // Groups).
  canLandArchiveEntity?: boolean;
  // Commenting is participation, gated by addComments rather than by authority
  // over the entity. Defaults to canEditEntity for callers that don't pass it.
  canCommentOnEntity?: boolean;
  // Reviewing and draft authoring are separate authorities too. Both default to
  // canEditEntity for callers that don't distinguish them.
  canReviewEntity?: boolean;
  canManageDraftsEntity?: boolean;
  // Publishing. The backend also narrows this per environment; this is the
  // project-level approximation used to decide whether to offer the action.
  canPublishEntity?: boolean;
  /**
   * Publish authority over the LIVE entity, without the revision's destination
   * term. `canPublishEntity` is change-aware, which is right for offering
   * Publish and wrong for offering CANCEL: the cancel endpoint judges a
   * pending schedule on coarse live-entity publish authority. Defaults to
   * `canPublishEntity` for callers that don't distinguish them.
   */
  canPublishEntityCoarse?: boolean;
  // Whether the viewer holds the DESTINATION side of this revision's relocation.
  // Publishing a draft is a publish wherever it lands, so the question is always
  // about the publish atom there — the narrow atoms below carry only the source
  // side. Pages own environment footprints, so they answer it with
  // `holdsRevisionDestination`; defaults to permitted for entities that never move.
  holdsLandingDestination?: boolean;
  // The viewer can bypass the approval requirement (admin).
  canBypassApproval: boolean;
  // The viewer can publish values their schema rejects (admin).
  canSkipSchemaValidation?: boolean;
  // When set, publishing is blocked and this reason is shown (e.g. the entity is
  // locked/frozen at a published revision). Drafts, edits, review requests, and
  // discarding stay available — only paths that advance the live state are hidden.
  publishBlockedReason?: string;
  // When set, requesting review and giving one are held and this reason is
  // shown (e.g. the page has unsaved edits the reviewer wouldn't be seeing).
  reviewBlockedReason?: string;
  // When set, Roll back and Revert are disabled and this reason is shown (e.g.
  // the entity can't be changed on the org's plan).
  revertBlockedReason?: string;
  selectRevision: (revision: Revision | null) => void;
  onPublish: (
    revisionId: string,
    options?: { skipSchemaValidation?: boolean },
  ) => Promise<void>;
  onDiscard: (revisionId: string) => Promise<void>;
  onReopen: (revisionId: string) => Promise<void>;
  // Opens the page-owned revert flow for a merged revision.
  onRevert?: (revision: Revision) => void;
  onCompareRevisions?: () => void;
  mutate: () => void | Promise<void>;
  // Only the publish actions, for hosts that render people, status and diff.
  actionsOnly?: boolean;
  // With actionsOnly: the review and conflict notices as to-do rows, the
  // review row worded from this summary.
  reviewTodo?: ReviewTodoSummary | null;
  // With reviewTodo: ends the list in a disabled Publish until it can
  // publish.
  publishPlaceholder?: boolean;
  // With actionsOnly: counts the host's requests to publish past review.
  bypassAsked?: number;
  // The server's answers for this revision, when the host has them. They
  // replace the predictions made from the live entity, which a revision whose
  // snapshot predates a move does not answer to.
  serverRights?: {
    canRequestReview: boolean;
    canRecall: boolean;
    canDiscard: boolean;
    canReopen: boolean;
    canComment: boolean;
    canEditDescription: boolean;
  };
}

// The generic "Review & Publish" tab for RevisionModel-backed entities
// (currently saved groups). Mirrors the layout of the feature-flag
// equivalent (components/Reviews/Feature/ReviewAndPublish.tsx) while running
// on the generic revision backend; the two share the entity-agnostic pieces
// (state machine, badges, people rows, diff gutters, comment refs).
export default function ReviewAndPublishTab<T>(
  props: ReviewAndPublishTabProps<T>,
) {
  if (!props.revision) {
    if (props.actionsOnly) return null;
    return (
      <Box pt="4">
        <Callout status="info">
          You are viewing the live version. Select a revision from the dropdown
          above to review or publish its changes.
        </Callout>
      </Box>
    );
  }
  return <ReviewAndPublishRevision {...props} revision={props.revision} />;
}

function ReviewAndPublishRevision<T>({
  revision,
  allRevisions,
  currentState,
  diffConfig,
  entityName = "",
  entityNoun = "revision",
  requiresApproval,
  reviewRules,
  canEditEntity,
  canRevertEntity,
  canLandRevertEntity,
  canDeleteEntity,
  canLandArchiveEntity,
  canCommentOnEntity,
  canReviewEntity,
  canManageDraftsEntity,
  canPublishEntity,
  canPublishEntityCoarse,
  canBypassApproval,
  canSkipSchemaValidation = false,
  holdsLandingDestination,
  publishBlockedReason,
  reviewBlockedReason,
  revertBlockedReason,
  selectRevision,
  onPublish,
  onDiscard,
  onReopen,
  onRevert,
  onCompareRevisions,
  mutate: mutateRevision,
  actionsOnly = false,
  reviewTodo = null,
  publishPlaceholder = true,
  bypassAsked = 0,
  serverRights,
}: ReviewAndPublishTabProps<T> & { revision: Revision }) {
  const { apiCall } = useAuth();
  const refreshNotifications = useRefreshNotifications();
  useResolveNotificationsAbout(
    actionsOnly
      ? null
      : {
          type: revision.target.type,
          id: revision.target.id,
          revisionId: revision.id,
        },
  );
  const mutate = useCallback(async () => {
    await Promise.all([mutateRevision(), refreshNotifications()]);
  }, [mutateRevision, refreshNotifications]);
  const { users, userId, getUserDisplay, organization, hasCommercialFeature } =
    useUser();
  const nameFor = (id: string) => users.get(id)?.name;
  const allEnvironments = useEnvironments();
  const envIds = allEnvironments.map((e) => e.id);
  // Adapt the generic revision's baked reviews[] + activityLog[] into the
  // shared timeline's RevisionLog shape.
  const timelineLogs = useMemo(
    () =>
      revisionTimelineLogs(revision, (id) => {
        const u = users.get(id);
        return {
          name: u?.name || getUserDisplay(id) || "",
          email: u?.email || "",
        };
      }),
    [revision, users, getUserDisplay],
  );

  const isActiveDraft = (ACTIVE_STATUSES as readonly string[]).includes(
    revision.status,
  );

  // ── Live vs. previously-published (mirrors the feature tab). The live
  // revision is the most recently merged one (matching the page's
  // `displayRevision` derivation); `previousPublishedRevision` is the merged
  // revision just before it — the target a "Roll back" restores. ──
  const merged = useMemo(() => mergedNewestFirst(allRevisions), [allRevisions]);
  const liveRevision = merged[0];
  const isLive =
    !isActiveDraft && !!liveRevision && liveRevision.id === revision.id;
  const previousPublishedRevision = isLive ? merged[1] : undefined;

  const isAuthor = !!userId && revision.authorId === userId;
  const contributorIds = useMemo(() => {
    const ids = revision.contributors ?? [];
    return ids.includes(revision.authorId) ? ids : [revision.authorId, ...ids];
  }, [revision.contributors, revision.authorId]);
  const isContributor = !!userId && contributorIds.includes(userId);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitErrorDetails, setSubmitErrorDetails] = useState<string | null>(
    null,
  );
  // A publish the schema refused, which an admin may push through.
  const [schemaBlocked, setSchemaBlocked] = useState(false);
  const [skipSchemaValidation, setSkipSchemaValidation] = useState(false);
  const failSubmit = (e: unknown, fallback: string) => {
    setSubmitError((e as Error).message || fallback);
    setSubmitErrorDetails(getErrorDetails(e));
    const refusedBySchema =
      e instanceof ApiCallError && e.override === "skipSchemaValidation";
    setSchemaBlocked(refusedBySchema);
    if (!refusedBySchema) setSkipSchemaValidation(false);
  };
  const [adminPublish, setAdminPublish] = useState(false);
  // A host's request to publish past review: each new count checks the bypass,
  // as does one already raised when this mounts.
  const [bypassSeen, setBypassSeen] = useState(0);
  if (bypassAsked !== bypassSeen) {
    setBypassSeen(bypassAsked);
    setAdminPublish(true);
  }
  const [showFixConflicts, setShowFixConflicts] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [confirmReopen, setConfirmReopen] = useState(false);
  const [actionsDropdownOpen, setActionsDropdownOpen] = useState(false);

  // Reset per-revision UI state when the selection changes. Includes the
  // transient dialog/dropdown toggles so a stale one from the previously viewed
  // revision can't carry over (the tab isn't remounted on switch). `submitting`
  // is intentionally left alone — it's owned by the in-flight async handlers.
  // Only on a change, not on mount, where a bypass asked for must stand.
  const choicesFor = useRef(revision.id);
  useEffect(() => {
    if (choicesFor.current === revision.id) return;
    choicesFor.current = revision.id;
    setSubmitError(null);
    setSchemaBlocked(false);
    setSkipSchemaValidation(false);
    setAdminPublish(false);
    setShowFixConflicts(false);
    setConfirmDiscard(false);
    setConfirmReopen(false);
    setActionsDropdownOpen(false);
  }, [revision.id]);

  // ── Sub-tabs (mirrors the feature Review & Publish tab): `#review` reads
  // as Conversation, `#review,changes` as Changes. Diff-ref widgets in
  // comments broadcast a sub-tab request before scrolling. ──
  const [urlHash, setUrlHash] = useURLHash();
  const subTabHash = urlHash?.split(",")[1];
  const subTab: ReviewSubTab =
    subTabHash === "changes"
      ? "changes"
      : subTabHash === "overview"
        ? "overview"
        : // No explicit sub-tab in the URL: a revision in review defaults to
          // Changes so reviewers land on the diff; otherwise Conversation.
          revision.status === "pending-review" ||
            revision.status === "changes-requested"
          ? "changes"
          : "overview";
  const setSubTab = useCallback(
    (t: ReviewSubTab) => {
      setUrlHash(t === "changes" ? "review,changes" : "review,overview");
    },
    [setUrlHash],
  );
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail === "overview" || detail === "changes") setSubTab(detail);
    };
    window.addEventListener(REVIEW_SUBTAB_EVENT, handler);
    return () => window.removeEventListener(REVIEW_SUBTAB_EVENT, handler);
  }, [setSubTab]);

  // ── Merge state: client-side conflict check of the proposed ops against
  // the live entity (the server re-checks on merge). ──
  const mergeResult = useMemo(() => {
    if (!isActiveDraft) return null;
    return checkMergeConflicts(
      revision.target.snapshot as unknown as Record<string, unknown>,
      currentState as unknown as Record<string, unknown>,
      revision.target.proposedChanges,
      getRevisionUpdatableFields(revision.target.type),
    );
  }, [
    isActiveDraft,
    revision.target.snapshot,
    revision.target.proposedChanges,
    revision.target.type,
    currentState,
  ]);
  const mergeSuccess = !mergeResult || mergeResult.success;

  // ── Diffs: live + proposed ops for active drafts ("what publish would
  // do"); base snapshot + ops for merged/discarded ("what this revision
  // changed"). ──
  const baseSnapshot = isActiveDraft
    ? currentState
    : (revision.target.snapshot as T);
  // A draft behind live lands only what it changed, as the server merges it.
  const proposedSnapshot = (
    isActiveDraft
      ? draftLandedState(revision, currentState as Record<string, unknown>)
      : applyTopLevelPatchOps(
          baseSnapshot as Record<string, unknown>,
          revision.target.proposedChanges,
        )
  ) as T;
  const { diffs, badges, customRenderGroups } = useRevisionDiff<T>(
    baseSnapshot,
    proposedSnapshot,
    diffConfig,
  );
  const hasChanges = diffs.length > 0;

  // ── Divergence: has the live entity moved since this draft's base snapshot?
  // (distinct from a hard merge conflict). With `requireRebaseBeforePublish` (or
  // a now-stale approval) this gates publishing and surfaces a "Rebase with
  // live" affordance — mirrors the feature flow. ──
  const behindLive = useRevisionBehindLive(revision, currentState, diffConfig);
  const diverged = isActiveDraft && behindLive;
  const requireRebase = !!organization?.settings?.requireRebaseBeforePublish;
  const staleApproval = revision.status === "approved" && diverged;
  const mustRebase =
    mergeSuccess && diverged && (requireRebase || staleApproval);

  // Governance result for the shared DivergenceNotice (the feature flow's
  // conflict / "rebase with live" banners). Built from the content-based
  // divergence above rather than version math, since revisions here have no
  // tracked base version.
  const governance: PublishGovernanceResult = {
    diverged,
    divergence: !mergeSuccess ? "conflict" : diverged ? "diverged" : "current",
    liveChanges: [],
    staleApproval,
    recommendRebase: !mergeSuccess || diverged || staleApproval,
    rebaseRequired: !mergeSuccess || mustRebase,
    canPublish: mergeSuccess && !mustRebase,
    blockReason: null,
  };
  const liveVersion = liveRevision?.version ?? 0;

  // ── Scheduled publish: a sibling draft's committed lock-others schedule
  // freezes publishing of this one (treated like the feature ramp/schedule lock). ──
  // Cheap array.find — no need to memoize.
  const lockingScheduledSibling = findPublishLockingScheduledRevision(
    allRevisions,
    revision.version,
  );
  const featureLockedBySchedule = !!lockingScheduledSibling;

  const scheduledPending = isScheduledPublishPending(revision);

  // ── Reviewers: latest active verdict per user. Cycle membership is persisted
  // on each review (`stale` is set by the model at every cycle reset — submit,
  // approval-reset, recall, reopen), so we read it directly rather than
  // recomputing cycle boundaries from the activity log. The separate
  // content-edit `stale` flag below is a display hint (a current-cycle verdict
  // that predates the last edit), not cycle membership. ──
  const reviewers = useMemo(() => {
    let lastContentEditAt: number | null = null;
    for (const e of revision.activityLog) {
      if (e.action !== "updated") continue;
      const t = new Date(e.dateCreated).getTime();
      if (lastContentEditAt === null || t > lastContentEditAt) {
        lastContentEditAt = t;
      }
    }
    const sorted = [...revision.reviews].sort(
      (a, b) =>
        new Date(a.dateCreated).getTime() - new Date(b.dateCreated).getTime(),
    );
    return standingReviews(sorted).map((r) => {
      const at = new Date(r.dateCreated);
      return {
        id: r.userId,
        status:
          r.decision === "approve"
            ? ("approved" as const)
            : ("changes-requested" as const),
        timestamp: at.toISOString(),
        user: r.user,
        stale: lastContentEditAt !== null && at.getTime() < lastContentEditAt,
      };
    });
  }, [revision.activityLog, revision.reviews]);
  const isReviewer = !!userId && reviewers.some((r) => r.id === userId);

  // Same footprint the server authorizes publishing with.
  const entityProject = (revision.target.snapshot as { project?: string })
    .project;
  const projects = entityProjects(revision.target.snapshot);
  const reviewFootprint = useMemo(
    () =>
      entityReviewFootprint(
        entityPublishFootprint(
          revision.target.type,
          revision.target.snapshot,
          revision.target.proposedChanges,
        ),
        serveFootprint(allEnvironments, {
          project: entityProject,
        }),
      ),
    [
      revision.target.type,
      revision.target.snapshot,
      revision.target.proposedChanges,
      allEnvironments,
      entityProject,
    ],
  );

  const {
    insufficientApprovers,
    insufficientApproverReasons,
    uncoveredFootprintEnvs,
    approvalsCoverFootprint,
    hasUncoveredApproval,
    requiredTeams,
  } = useApprovalCoverage({
    reviewers,
    footprint: reviewFootprint,
    envIds,
    model: revision.target.type,
    projects: reviewCoverageProjects(
      revision.target.type,
      revision.target.snapshot,
      revision.target.proposedChanges,
    ),
    reviewRules,
  });

  // For the stale-approval banner: when the surviving approval was given (the
  // latest non-stale "approved" verdict in the current cycle). A revisions-since
  // count can't be passed — generic revisions track no base version
  // (approvedBaseVersion is feature-only), so DivergenceNotice falls back to its
  // unquantified "changes were published since" phrasing for that dimension.
  const approvedAt = useMemo<string | null>(() => {
    const approvals = reviewers
      .filter((r) => r.status === "approved")
      .map((r) => r.timestamp)
      .sort();
    return approvals[approvals.length - 1] ?? null;
  }, [reviewers]);

  // ── Review requester: whoever submitted the revision for review, for the
  // header's "<name> requested review to merge …" line. Attribute it to the
  // latest "review-requested" activity entry (the dedicated submit-for-review
  // action); older revisions predating that action fall back to the legacy
  // "reopened" stopgap, then to the author, and named from the stored actor. ──
  const reviewRequest = useMemo(() => {
    const sorted = [...revision.activityLog].sort(
      (a, b) =>
        new Date(b.dateCreated).getTime() - new Date(a.dateCreated).getTime(),
    );
    return (
      sorted.find((e) => e.action === "review-requested") ??
      sorted.find((e) => e.action === "reopened")
    );
  }, [revision.activityLog]);
  const reviewRequested =
    requiresApproval &&
    (revision.status === "pending-review" ||
      revision.status === "approved" ||
      revision.status === "changes-requested");
  const reviewRequesterName = reviewRequested
    ? eventUserLabel(
        reviewRequest?.user ??
          revisionActor(revision, reviewRequest?.userId ?? revision.authorId),
        { nameFor },
      )
    : "";

  const isBlockedContributor =
    !!userId &&
    hasCommercialFeature("require-approvals") &&
    isUserBlockedFromApproving({
      settings: organization?.settings,
      entityType: revision.target.type,
      revision,
      userId,
    });

  const autopublishOnApproval =
    isAutopublishOnApprovalEnabled(
      organization?.settings,
      revision.target.type,
      projects,
      revision.target.snapshot,
    ) && hasCommercialFeature("require-approvals");
  const revisionAutoPublishArmed = !!revision.autoPublishOnApproval;

  const canReviewOrEdit = canReviewEntity ?? canEditEntity;
  const canDraftOrEdit = canManageDraftsEntity ?? canEditEntity;
  const hasRevertAuthority = canRevertEntity ?? canEditEntity;
  // Commenting is participation, not authority over the entity: the server
  // accepts the addComments atom OR draft OR review authority.
  const canComment =
    serverRights?.canComment ??
    ((canCommentOnEntity ?? canEditEntity) ||
      canDraftOrEdit ||
      canReviewOrEdit);
  // Revert authority alone is enough — a revert-only role holds no draft rights
  // — and draft authority is enough to PROPOSE one. Mirrors the Feature pane;
  // the revert modal narrows the routes to the ones actually held.
  const canRevertOrEdit = hasRevertAuthority || canDraftOrEdit;
  // Advancing a draft (request review / recall / discard) is not editing its
  // content. Mirrors the server's canAdvanceRevision, which re-checks purity.
  const draftStagesRevert = !!revision.revertedFrom;
  // Same predicates the server applies, so the button and the endpoint agree:
  // whether the draft archives the entity at all, and whether that's all it does.
  const liveArchived = !!(currentState as { archived?: boolean }).archived;
  const draftArchives = isArchiveTransition({
    proposed: proposedArchivedValue(revision.target.proposedChanges),
    current: liveArchived,
  });
  const draftIsPureArchive = isPureArchiveRevision({
    proposedChanges: revision.target.proposedChanges,
    current: liveArchived,
  });
  const narrowAtom = hasRevertAuthority || !!canDeleteEntity;
  const canAdvanceDraft =
    serverRights?.canRequestReview ??
    (canDraftOrEdit ||
      (isAuthor && narrowAtom) ||
      (hasRevertAuthority && draftStagesRevert) ||
      (!!canDeleteEntity && draftIsPureArchive));
  // DISCARDING is narrower than advancing, matching `canDiscardRevision`: draft
  // authority or authorship only. A narrow atom lets you land a draft or leave it —
  // not throw away someone else's work, possibly mid-review.
  const canDiscardDraft =
    serverRights?.canDiscard ?? (canDraftOrEdit || isAuthor);
  // Publish authority, or a narrow atom that could land this exact change in
  // one step: a pure revert under revert, a pure archive under delete.
  // Archiving needs delete whatever else it carries; unarchiving is an
  // ordinary publish. Landing a revert answers for the environments it
  // restores, so this arm takes the landing value, not the project-scoped
  // `canRevertEntity`.
  const canLandRevert = canLandRevertEntity ?? hasRevertAuthority;
  // A draft that relocates the entity also takes publish authority in the
  // DESTINATION, so the narrow-atom fallbacks must not offer Publish on source
  // authority alone.
  const holdsDestination = holdsLandingDestination ?? true;
  const canLandArchive = canLandArchiveEntity ?? canDeleteEntity;
  // `holdsDestination` gates EVERY landing route, not just the narrow-atom
  // fallbacks: landing a relocating draft is a publish wherever it lands, and
  // it is vacuously true for a draft that relocates nothing, so ANDing it once
  // is both safe and structural.
  const canPublishOrEdit =
    (!draftArchives || !!canLandArchive) &&
    holdsDestination &&
    ((canPublishEntity ?? canEditEntity) ||
      (draftStagesRevert && canLandRevert) ||
      (!!canLandArchive && draftIsPureArchive));
  // Whether the viewer holds any authority at all — for the overflow menu and
  // the no-permission notice. Each individual action gates on its own atom.
  // The endpoint asks author-or-draft, NOT the widened advance rule — reopen
  // has no narrow-atom exemption.
  const canReopenDraft =
    serverRights?.canReopen ?? (canDraftOrEdit || isAuthor);
  const hasAnyAuthority =
    canDraftOrEdit ||
    canReviewOrEdit ||
    canRevertOrEdit ||
    canPublishOrEdit ||
    !!serverRights?.canReopen;
  // The whole review cycle accepts verdicts, "approved" included (matching the
  // server): an approval that doesn't satisfy coverage or a required team must
  // not lock out the one that would.
  const canReview =
    isInReviewCycle(revision.status) && !isAuthor && canReviewOrEdit;

  // ── Comments: posted as `comment`-decision reviews on the generic
  // revision endpoint; diff-ref blocks in the markdown resolve to gutter
  // markers in the Changes tab's JSON diffs. ──
  const getUserName = useCallback(
    (id: string) => {
      const u = users.get(id);
      return u?.name || u?.email || undefined;
    },
    [users],
  );
  const submitComment = useCallback(
    async (comment: string) => {
      await apiCall(`/revision/${revision.id}/review`, {
        method: "POST",
        body: JSON.stringify({ decision: "comment", comment }),
      });
      await mutate();
    },
    [apiCall, revision.id, mutate],
  );
  const diffCommentAnchors = useMemo(
    () => buildAnchoredCommentMapFromReviews(revision.reviews, getUserName),
    [revision.reviews, getUserName],
  );
  const diffComments = useMemo<DiffCommentsProps>(
    () => ({
      anchors: diffCommentAnchors,
      onSubmitNew: isActiveDraft && canComment ? submitComment : undefined,
    }),
    [diffCommentAnchors, isActiveDraft, canComment, submitComment],
  );

  // A dated schedule the user configured that the schedule endpoint would refuse
  // until review is requested, so it rides THIS request instead. A ref rather than
  // state: it is read at submit and never rendered, so re-rendering on every
  // keystroke of the date picker would be pure cost.
  const stagedSchedule = useRef<{
    scheduledPublishAt: string;
    lockEdits: boolean;
    lockOthers: boolean;
  } | null>(null);

  // ── Lifecycle actions ──
  const doRequestReview = async () => {
    setSubmitError(null);
    setSubmitting(true);
    try {
      const staged = stagedSchedule.current;
      await apiCall(`/revision/${revision.id}/submit`, {
        method: "POST",
        // Preserve whatever arming the user set via ScheduledPublishControl —
        // including a staged DATE, which has nowhere else to be persisted from.
        body: JSON.stringify({
          autoPublishOnApproval: !!revision.autoPublishOnApproval,
          ...(staged
            ? {
                scheduledPublishAt: staged.scheduledPublishAt,
                scheduledPublishLockEdits: staged.lockEdits,
                scheduledPublishLockOthers: staged.lockOthers,
              }
            : {}),
        }),
      });
      await mutate();
    } catch (e) {
      failSubmit(e, "Failed to request review");
    } finally {
      setSubmitting(false);
    }
  };

  const doPublish = async () => {
    setSubmitError(null);
    setSubmitting(true);
    try {
      await onPublish(
        revision.id,
        skipSchemaValidation ? { skipSchemaValidation: true } : undefined,
      );
      void refreshNotifications();
    } catch (e) {
      failSubmit(e, "Failed to publish");
    } finally {
      setSubmitting(false);
    }
  };

  // Pull a review request back to draft (clears verdicts; disarms auto-publish).
  const doRecallReview = async () => {
    setSubmitError(null);
    setSubmitting(true);
    try {
      await apiCall(`/revision/${revision.id}/recall-review`, {
        method: "POST",
      });
      await mutate();
    } catch (e) {
      failSubmit(e, "Failed to return to draft");
    } finally {
      setSubmitting(false);
    }
  };

  // Retract the current user's own review verdict.
  const doUndoReview = async () => {
    setSubmitError(null);
    setSubmitting(true);
    try {
      await apiCall(`/revision/${revision.id}/undo-review`, { method: "POST" });
      await mutate();
    } catch (e) {
      failSubmit(e, "Failed to retract review");
    } finally {
      setSubmitting(false);
    }
  };

  // Rebase onto current live. Clean (no conflicts) → apply the up-to-date merge
  // directly; conflicting → open the conflict-resolution modal.
  const doRebase = async () => {
    if (!mergeSuccess) {
      setShowFixConflicts(true);
      return;
    }
    setSubmitError(null);
    setSubmitting(true);
    try {
      const res = await apiCall<{ revision?: Revision }>(
        `/revision/${revision.id}/rebase`,
        {
          method: "POST",
          body: JSON.stringify({
            strategies: {},
            mergeResultSerialized: JSON.stringify({ conflicts: [] }),
          }),
        },
      );
      if (res?.revision) selectRevision(res.revision);
      await mutate();
    } catch (e) {
      failSubmit(e, "Failed to rebase");
    } finally {
      setSubmitting(false);
    }
  };

  // Reviewer popover submission. Throws so the popover surfaces the error
  // inline. "Approve and publish" on an armed revision goes through
  // approve-and-publish; the backend auto-publish also fires on a plain
  // approve when armed.
  const submitReviewDecision = async (
    decision: "comment" | "request-changes" | "approve",
    comment: string,
  ) => {
    if (decision === "approve" && revisionAutoPublishArmed) {
      await apiCall(`/revision/${revision.id}/approve-and-publish`, {
        method: "POST",
        body: JSON.stringify({ comment }),
      });
    } else {
      await apiCall(`/revision/${revision.id}/review`, {
        method: "POST",
        body: JSON.stringify({ decision, comment }),
      });
    }
    await mutate();
  };

  // ── CTA state machine (shared with the feature tab). Feature-only inputs
  // are neutralized: no experiments, ramps, scheduled-publish locks, or
  // rebase governance here — conflicts gate publishing via `mergeSuccess`. ──
  const state = getReviewAndPublishState({
    // The generic engine leaves status alone on edit, so `changes-requested`
    // re-submits rather than dead-ending.
    editsResetStatus: false,
    requireReviews: requiresApproval,
    status: toBadgeStatus(revision.status),
    mergeSuccess,
    hasChanges,
    canManageDraft: canAdvanceDraft,
    isReviewRequester: isAuthor,
    isContributor,
    // The generic engine grants recall to the AUTHOR only — contributors go
    // through the permission arm.
    isDraftOwner: isAuthor,
    isReviewer,
    adminPublish,
    hasSelectedExperiments: false,
    onlyScheduledSelected: false,
    scheduledStartDay: null,
    experimentsStep: false,
    featureLockedByRamp: false,
    featureLockedBySchedule,
    checklistIncomplete: false,
    checklistBlocked: false,
    checklistAcknowledged: false,
    governanceCanPublish:
      !mustRebase &&
      (!requiresApproval ||
        (approvalsCoverFootprint && requiredTeams.satisfied)),
  });
  const canRecallReview = serverRights
    ? serverRights.canRecall && isInReviewCycle(revision.status)
    : state.canRecallReview;

  // The publish controls (admin-bypass checkbox + Publish button) show only when
  // the revision is publishable or an admin can bypass — mirrors the feature's
  // showPublishSection, so a disabled Publish button isn't shown prematurely on a
  // not-yet-approved draft.
  // Approved-but-uncovered is the state that most needs the bypass affordance.
  const adminBypassAvailable =
    canBypassApproval &&
    requiresApproval &&
    mergeSuccess &&
    hasChanges &&
    (revision.status !== "approved" ||
      !approvalsCoverFootprint ||
      !requiredTeams.satisfied ||
      adminPublish);

  // Renders in every phase, so it must claim no status: an uncovered approval
  // can still stand after a later "changes requested" verdict.
  const coverageBlockMessage = hasUncoveredApproval
    ? uncoveredFootprintEnvs.length
      ? `None of this draft's approvals cover ${uncoveredFootprintEnvs.join(", ")}. Someone with review access there must approve it.`
      : `None of this draft's approvals cover everything it changes.`
    : null;
  const approvalGateUnmet =
    requiresApproval && (!requiredTeams.satisfied || hasUncoveredApproval);
  // An approved revision warrants the band only while a gate is unmet —
  // otherwise "Publishing is blocked" would contradict an enabled CTA.
  const showApprovalBand =
    requiresApproval &&
    state.submitAction !== "publish" &&
    isActiveDraft &&
    (revision.status !== "approved" || approvalGateUnmet);

  // The publish section's own post-approval gate (see below).
  const publishGated =
    requiresApproval &&
    !adminPublish &&
    state.submitAction === "publish" &&
    (!requiredTeams.satisfied || hasUncoveredApproval);
  // As a to-do list, an approval that clears every gate is a done row.
  const showApprovedTodo =
    !!reviewTodo &&
    requiresApproval &&
    isActiveDraft &&
    revision.status === "approved" &&
    !showApprovalBand &&
    !publishGated;

  // Whether the publish section below has anything to show. Each term mirrors
  // one child's own condition; without this the divider rendered around an
  // empty box.
  const publishSectionHasContent =
    governance.divergence !== "current" ||
    staleApproval ||
    (isActiveDraft &&
      (!publishBlockedReason ||
        isScheduledPublishPending(revision) ||
        !!revision.autoPublishOnApproval)) ||
    adminBypassAvailable ||
    state.submitAction === "publish" ||
    !canPublishOrEdit ||
    !!publishBlockedReason ||
    featureLockedBySchedule ||
    !!submitError ||
    !hasChanges ||
    !requiresApproval;

  const doSubmit = async () => {
    if (state.submitAction === "request-review") return doRequestReview();
    if (state.submitAction === "publish") return doPublish();
  };

  // ── Shared layout pieces ──
  // The live revision reads as a green "Live" badge (matching the feature
  // tab); other terminal/merged revisions fall back to "Locked".
  const statusForBadge = isLive ? "live" : toBadgeStatus(revision.status);
  // The actions-column header band reflects the review lifecycle, not deployment
  // state — "Live"/"Locked" aren't lifecycle stages, so terminal (merged/live)
  // revisions all read as "Published" (grey) here, matching the feature tab. The
  // title badge above still shows the precise Live/Locked state; discarded stays
  // as-is (it can be reopened).
  const isDiscarded = revision.status === "discarded";
  const headerStatus: Parameters<typeof revisionStatusColor>[0] = isActiveDraft
    ? statusForBadge
    : isDiscarded
      ? "discarded"
      : "published";
  const headerStatusColor = revisionStatusColor(headerStatus);
  const headerStatusLabel = isActiveDraft
    ? revisionStatusLabel(statusForBadge)
    : isDiscarded
      ? "Discarded"
      : "Published";
  const headerStatusIcon = isActiveDraft ? (
    revisionStatusIcon(statusForBadge)
  ) : isDiscarded ? (
    revisionStatusIcon("discarded")
  ) : (
    <PiGitMergeBold />
  );
  const headerTitle =
    revision.title?.trim() ||
    revision.comment?.trim() ||
    `Revision ${revision.version ?? ""}`.trim();

  // Other active drafts of this entity, surfaced as quick navigation in the
  // header — mirrors the feature flow's "N other drafts need attention" nav.
  const otherAttentionDrafts = allRevisions
    .filter(
      (r) =>
        (ACTIVE_STATUSES as readonly string[]).includes(r.status) &&
        r.id !== revision.id,
    )
    .sort((a, b) => (b.version ?? 0) - (a.version ?? 0));
  // The shared Review & Publish top section (title + status + merging line +
  // other-drafts nav + sub-tab bar). Saved groups has no distinct base revision,
  // so `baseVersion` is omitted (the "· based on revision N" text is feature-only).
  const reviewHeader = (
    <ReviewHeader
      title={headerTitle}
      badgeStatus={statusForBadge}
      version={revision.version ?? 0}
      liveVersion={liveVersion}
      reviewRequesterName={reviewRequesterName || undefined}
      lifecycle={
        revision.status === "merged"
          ? "merged"
          : revision.status === "discarded"
            ? "discarded"
            : "active"
      }
      publishedDate={revision.resolution?.dateCreated}
      otherDrafts={otherAttentionDrafts.map((r) => ({
        key: r.id,
        version: r.version ?? 0,
        title: r.title,
        badge: {
          version: r.version ?? 0,
          status: toBadgeStatus(r.status),
        } as RevisionLike,
        onNavigate: () => selectRevision(r),
      }))}
      subTab={subTab}
      setSubTab={setSubTab}
      onCompareRevisions={onCompareRevisions}
    />
  );

  const leftColumn = (
    <>
      {subTab === "overview" && (
        <RevisionDescription
          description={revision.comment}
          canEdit={
            isActiveDraft &&
            (serverRights?.canEditDescription ?? canDraftOrEdit)
          }
          onEdit={async (value) => {
            await apiCall(`/revision/${revision.id}/description`, {
              method: "PATCH",
              body: JSON.stringify({ description: value }),
            });
            await mutate();
          }}
          editorMeta={
            <>
              <EventUser
                user={revisionActor(revision, revision.authorId)}
                display="avatar-name"
                size="sm"
                wrap={true}
              />
              {users.get(revision.authorId)?.email && (
                <OverflowText
                  maxWidth={220}
                  title={users.get(revision.authorId)?.email}
                  style={{
                    color: "var(--gray-9)",
                    fontSize: "var(--font-size-1)",
                  }}
                >
                  {`<${users.get(revision.authorId)?.email}>`}
                </OverflowText>
              )}
              <Box flexShrink="0" style={{ whiteSpace: "nowrap" }}>
                <Text size="sm" color="text-low">
                  {" · "}
                  {datetime(revision.dateUpdated)}
                </Text>
              </Box>
            </>
          }
        />
      )}

      {subTab === "overview" ? (
        <Box className="appbox" p="4" mb="0">
          <RevisionDiff
            diffs={diffs}
            badges={badges}
            customRenderGroups={customRenderGroups}
            variant="formatted"
            collapsedMaxHeight={250}
          />
        </Box>
      ) : (
        // Changes tab: the feature's diff chrome (JSON/raw toggle + Copy-as),
        // fed the saved-group diff items.
        <Box className="appbox" mb="0">
          <RevisionDiffContent
            diffs={diffs}
            diffComments={diffComments}
            raw={{ before: baseSnapshot, after: proposedSnapshot }}
            entityName={entityName}
            entityNoun={entityNoun}
            formats={["json", "raw"]}
          />
        </Box>
      )}

      <Box mb="4">
        <RevisionTimeline
          logs={timelineLogs}
          uncoveredApproverReasons={insufficientApproverReasons}
          onRetractVerdict={state.canUndoReview ? doUndoReview : undefined}
          collapseFilter={
            subTab === "overview"
              ? (l) => REVIEW_ACTIVITY_ACTIONS.has(l.action)
              : undefined
          }
          onEditComment={
            isActiveDraft && canComment
              ? async (logId, comment) => {
                  await apiCall(`/revision/${revision.id}/comment/${logId}`, {
                    method: "PUT",
                    body: JSON.stringify({ comment }),
                  });
                  await mutate();
                }
              : undefined
          }
          onDeleteComment={
            isActiveDraft && canComment
              ? async (logId) => {
                  await apiCall(`/revision/${revision.id}/comment/${logId}`, {
                    method: "DELETE",
                  });
                  await mutate();
                }
              : undefined
          }
        />

        {/* Composer below the timeline — entries are chronological (newest
            at the bottom), so new comments appear right above it. */}
        {isActiveDraft && canComment && (
          <Flex align="start" gap="3" mt="4">
            <Box flexShrink="0">
              <EventUser
                user={{
                  type: "dashboard",
                  id: userId || "",
                  name: (userId && users.get(userId)?.name) || "",
                  email: (userId && users.get(userId)?.email) || "",
                }}
                display="avatar"
                size="md"
              />
            </Box>
            <Box flexGrow="1" style={{ minWidth: 0 }}>
              <Flex align="center" style={{ height: 32 }}>
                <Heading as="h4" size="sm" mb="0">
                  Add a comment
                </Heading>
              </Flex>
              <CommentComposer
                placeholder="Leave a comment…"
                onSubmit={submitComment}
                mentions
              />
            </Box>
          </Flex>
        )}
      </Box>
    </>
  );

  const peopleSection = (
    <>
      {contributorIds.length > 0 && (
        <Box mb="3">
          <Text size="md" weight="medium" color="text-high" as="div" mb="2">
            Contributors
          </Text>
          <Flex direction="column" gap="2">
            {contributorIds.map((id) => (
              <PersonRow key={id} user={revisionActor(revision, id)} />
            ))}
          </Flex>
        </Box>
      )}

      {requiresApproval && reviewers.length > 0 && (
        <Box mb="3">
          <Text size="md" weight="medium" color="text-high" as="div" mb="2">
            Reviewers
          </Text>
          <Flex direction="column" gap="2">
            {reviewers.map(({ id, status, timestamp, stale, user }) => {
              const reviewer = user ?? revisionActor(revision, id);
              return (
                <PersonRow
                  key={id}
                  user={reviewer}
                  trailing={
                    <ReviewerVerdictIcon
                      status={status}
                      name={eventUserLabel(reviewer, { nameFor })}
                      timestamp={timestamp}
                      stale={stale}
                      uncoveredReason={
                        insufficientApprovers.has(id)
                          ? insufficientApproverReasons.get(id)
                          : undefined
                      }
                    />
                  }
                />
              );
            })}
          </Flex>
        </Box>
      )}
    </>
  );

  const actionsColumnHeader = (
    <CardHeader background={`var(--${headerStatusColor}-a3)`}>
      <Flex
        align="center"
        gap="2"
        style={{ color: `var(--${headerStatusColor}-11)` }}
      >
        {headerStatusIcon && (
          <Box style={{ fontSize: 18, lineHeight: 1, display: "flex" }}>
            {headerStatusIcon}
          </Box>
        )}
        <Heading as="h4" size="sm">
          <span style={{ color: `var(--${headerStatusColor}-11)` }}>
            {headerStatusLabel}
          </span>
        </Heading>
      </Flex>

      {/* Exactly the disjunction of the items below — anything wider renders
          an empty menu. */}
      {isActiveDraft &&
        (canRecallReview ||
          state.canUndoReview ||
          canAdvanceDraft ||
          canDiscardDraft) && (
          <Box ml="auto" style={{ marginRight: -6 }}>
            <DropdownMenu
              trigger={
                <MoreMenuTrigger label="Draft actions" style={{ margin: 0 }} />
              }
              open={actionsDropdownOpen}
              onOpenChange={setActionsDropdownOpen}
              menuPlacement="end"
              variant="soft"
            >
              <DropdownMenuGroup>
                {canRecallReview && (
                  <DropdownMenuItem
                    disabled={submitting}
                    onClick={() => {
                      setActionsDropdownOpen(false);
                      doRecallReview();
                    }}
                  >
                    Revert to draft
                  </DropdownMenuItem>
                )}
                {state.canUndoReview && (
                  <DropdownMenuItem
                    disabled={submitting}
                    onClick={() => {
                      setActionsDropdownOpen(false);
                      doUndoReview();
                    }}
                  >
                    Retract review
                  </DropdownMenuItem>
                )}
                {canDiscardDraft && (
                  <DropdownMenuItem
                    color="red"
                    disabled={submitting}
                    onClick={() => {
                      setActionsDropdownOpen(false);
                      setConfirmDiscard(true);
                    }}
                  >
                    Discard draft
                  </DropdownMenuItem>
                )}
              </DropdownMenuGroup>
            </DropdownMenu>
          </Box>
        )}
    </CardHeader>
  );

  // ── Read-only actions column (merged / discarded) ──
  const readonlyActionsColumn = (
    <Box
      className="appbox"
      style={{
        position: "sticky",
        top: "calc(var(--page-top-offset) + var(--space-5))",
        overflow: "hidden",
      }}
    >
      {actionsColumnHeader}
      <Box p="4">
        {peopleSection}

        <Box mt="5" mb="4">
          <HelperText status="info" size="sm">
            {revision.status === "discarded" ? (
              <>
                This revision was discarded. Reopen it as a draft to continue
                editing, mark it ready for review, and publish.
              </>
            ) : isLive ? (
              <>
                This revision is currently live. Rolling back reverts to a
                previously published revision.
              </>
            ) : (
              <>
                This revision was published and is now locked.
                {onRevert ? " You can revert back to this revision." : ""}
              </>
            )}
          </HelperText>
        </Box>

        {revision.status === "discarded" ? (
          <Button
            onClick={() => setConfirmReopen(true)}
            disabled={!canReopenDraft}
            style={{ width: "100%" }}
          >
            Reopen as draft
          </Button>
        ) : isLive ? (
          onRevert ? (
            <Button
              color="red"
              variant="outline"
              onClick={() =>
                previousPublishedRevision && onRevert(previousPublishedRevision)
              }
              disabled={
                !canRevertOrEdit ||
                !previousPublishedRevision ||
                !!revertBlockedReason
              }
              style={{ width: "100%" }}
            >
              Roll back
            </Button>
          ) : null
        ) : onRevert ? (
          <Button
            color="red"
            variant="outline"
            onClick={() => onRevert(revision)}
            disabled={!canRevertOrEdit || !!revertBlockedReason}
            style={{ width: "100%" }}
          >
            Revert to this revision
          </Button>
        ) : null}

        {/* Each button above greys out on its own atom, so a viewer holding
            some other authority needs the reason spelled out — otherwise the
            disabled control reads as a bug. */}
        {revision.status === "discarded" && !canReopenDraft && (
          <PermissionBlocker mt="2">
            You don&apos;t have permission to edit drafts for this {entityNoun}.
          </PermissionBlocker>
        )}
        {revision.status !== "discarded" && onRevert && revertBlockedReason && (
          <Callout status="warning" size="sm" mt="2">
            {revertBlockedReason}
          </Callout>
        )}
        {revision.status !== "discarded" && onRevert && !canRevertOrEdit && (
          <PermissionBlocker mt="2">
            You don&apos;t have permission to revert this {entityNoun}.
          </PermissionBlocker>
        )}

        {!hasAnyAuthority && !canComment && (
          <PermissionBlocker size="md" mt="5">
            You don&apos;t have permission to manage revisions for this entity.
          </PermissionBlocker>
        )}
        {isLive &&
          canRevertOrEdit &&
          onRevert &&
          !previousPublishedRevision && (
            <HelperText status="info" size="md" mt="5">
              There is no previously published revision to roll back to.
            </HelperText>
          )}
      </Box>
    </Box>
  );

  // ── Active-draft actions column ──
  const draftActionsColumn = (
    <Box
      className={actionsOnly ? undefined : "appbox"}
      style={
        actionsOnly
          ? undefined
          : {
              position: "sticky",
              top: "calc(var(--page-top-offset) + var(--space-5))",
              overflow: "hidden",
            }
      }
    >
      {!actionsOnly && actionsColumnHeader}
      <Box p={actionsOnly ? "0" : "4"}>
        {!actionsOnly && peopleSection}

        {/* Right under the Reviewers status. The waiting phase is suppressed
            when the publish section renders below — "waiting for a reviewer"
            next to a working Publish button reads as a contradiction. */}
        {showApprovedTodo && (
          <ApprovalStatusBand
            phase="approved"
            unmet={[]}
            todo={reviewTodo}
            teamRules={requiredTeams.rules}
          />
        )}
        {showApprovalBand && (
          <Box mt={reviewTodo ? "0" : "4"}>
            <ApprovalStatusBand
              todo={reviewTodo}
              teamRules={requiredTeams.rules}
              phase={
                revision.status === "approved"
                  ? "gated"
                  : // Suppressed only when a working Publish CTA renders below
                    // (admin bypass) — "waiting" next to it reads as a
                    // contradiction. publishSectionHasContent is too broad: it
                    // is true for any active draft.
                    state.waitingForReview &&
                      !canReview &&
                      !adminBypassAvailable
                    ? "waiting"
                    : "draft"
              }
              footprint={reviewFootprint}
              unmet={requiredTeams.unmet}
              coverageMessage={coverageBlockMessage}
              showSelfApprovalNote={!!isBlockedContributor && canReview}
              canRecallReview={canRecallReview}
              recallDisabled={submitting}
              onRecallReview={doRecallReview}
            />
          </Box>
        )}

        {/* Mirrors every child's render condition — an empty box still draws
            its margin. */}
        {((canReview && requiresApproval && !adminPublish && !actionsOnly) ||
          (state.hasSubmit && state.submitAction === "request-review") ||
          publishSectionHasContent) && (
          <Box mt={showApprovalBand || reviewTodo ? "0" : "6"}>
            {/* Submit review — reviewer action, opens the comment/decision
              popover */}
            {canReview &&
              requiresApproval &&
              !adminPublish &&
              !actionsOnly &&
              reviewBlockedReason && (
                <HelperText status="info" size="sm" mb="4">
                  {reviewBlockedReason}
                </HelperText>
              )}
            {canReview &&
              requiresApproval &&
              !adminPublish &&
              !actionsOnly &&
              !reviewBlockedReason && (
                <Flex direction="column" gap="3" mb="4">
                  <ReviewCommentPopover
                    onSubmit={submitReviewDecision}
                    allowPublishOnApprove={autopublishOnApproval}
                    autoPublishArmed={revisionAutoPublishArmed}
                    autoPublishScheduled={scheduledPending}
                    canReviewerPublish={canPublishOrEdit}
                    publishBlocked={
                      !mergeSuccess ||
                      !hasChanges ||
                      mustRebase ||
                      !!publishBlockedReason
                    }
                    isBlockedContributor={!!isBlockedContributor}
                    storageKey={`review-comment:${revision.target.type}:${revision.id}`}
                    onSuccess={() => {}}
                    trigger={
                      <Button
                        // Outline once publishing is live or armed on a schedule —
                        // either way review is no longer the primary action.
                        variant={
                          state.submitAction === "publish" &&
                          state.ctaEnabled &&
                          canPublishOrEdit
                            ? "outline"
                            : undefined
                        }
                        style={{ width: "100%" }}
                        icon={<PiCaretDownBold />}
                        iconPosition="right"
                      >
                        Submit review
                      </Button>
                    }
                    side="bottom"
                    align="center"
                  />
                </Flex>
              )}

            {/* Step CTA: Request Review */}
            {state.hasSubmit && state.submitAction === "request-review" && (
              <Box mt="4">
                <Button
                  variant="soft"
                  onClick={doSubmit}
                  loading={submitting}
                  disabled={
                    !state.ctaEnabled ||
                    !canAdvanceDraft ||
                    !!reviewBlockedReason
                  }
                  style={{ width: "100%" }}
                >
                  {state.ctaLabel}
                </Button>
                {canAdvanceDraft && reviewBlockedReason && (
                  <HelperText status="info" size="sm" mt="2">
                    {reviewBlockedReason}
                  </HelperText>
                )}
                {/* A greyed-out button with no reason reads as a bug — mirrors
                  the Feature flow. */}
                {!canAdvanceDraft && (
                  <PermissionBlocker mt="2">
                    You don&apos;t have permission to mark this draft ready for
                    review.
                  </PermissionBlocker>
                )}
              </Box>
            )}

            {/* Publish section. The divider and its padding belong to the
              section — rendered unconditionally they draw a separator around
              nothing (e.g. a deleter on a pure-archive draft pending review). */}
            {publishSectionHasContent && (
              <Box
                // Without the divider, still clear of a Request Review above.
                mt={
                  !reviewTodo
                    ? "4"
                    : state.hasSubmit && state.submitAction === "request-review"
                      ? "3"
                      : "0"
                }
                pt={reviewTodo ? "0" : "4"}
                style={
                  reviewTodo
                    ? undefined
                    : { borderTop: "1px solid var(--gray-a5)" }
                }
              >
                {/* Post-approval gates — the band above covers pre-approval.
                  Shown regardless of publish authority: what gates the draft is
                  worth knowing even to someone who can't publish it. Hidden
                  while the admin bypass is checked — "blocked" next to an
                  enabled Publish button reads as a contradiction. */}
                {publishGated && (
                  <Box mb={reviewTodo ? "0" : "4"}>
                    <ApprovalStatusBand
                      todo={reviewTodo}
                      teamRules={requiredTeams.rules}
                      phase="gated"
                      footprint={reviewFootprint}
                      unmet={requiredTeams.satisfied ? [] : requiredTeams.unmet}
                      coverageMessage={coverageBlockMessage}
                    />
                  </Box>
                )}

                {/* Conflict / divergence / stale-approval banners — shared with the
                feature flow so the revision tab reads identically. */}
                {(governance.divergence !== "current" || staleApproval) && (
                  <Box mb="3">
                    <DivergenceNotice
                      todo={!!reviewTodo}
                      governance={governance}
                      liveVersion={liveVersion}
                      baseVersion={liveVersion}
                      canRebase={canDraftOrEdit}
                      updating={submitting}
                      onResolveConflicts={() => setShowFixConflicts(true)}
                      onUpdateFromLive={doRebase}
                      approvedAt={approvedAt}
                    />
                  </Box>
                )}

                {/* Auto-publish / scheduled-publish arming (also works post-request).
                Mirrors the feature publish section: directly under the
                divergence notice, above the admin-bypass + Publish button.
                Hidden when publishing is blocked (e.g. a locked config) — a
                schedule would just fail to fire. */}
                {isActiveDraft &&
                  // Anything ARMED keeps the control reachable so it can be called off,
                  // not just a dated schedule: "publish when approved" carries no date, so
                  // `isScheduledPublishPending` is false for it and blocking publish would
                  // otherwise strand it with no way to disarm.
                  (!publishBlockedReason ||
                    isScheduledPublishPending(revision) ||
                    !!revision.autoPublishOnApproval) && (
                    <ScheduledPublishControl
                      revision={revision}
                      pending={isScheduledPublishPending(revision)}
                      lockActive={isScheduledPublishLockActive(revision)}
                      schedulePublishPath={`/revision/${revision.id}/schedule-publish`}
                      toggleAutoPublishPath={`/revision/${revision.id}/toggle-auto-publish`}
                      entityNoun={entityNoun}
                      // Arming a schedule commits a future publish, and the
                      // endpoint requires the publish atom itself — the
                      // narrow-atom landing fallbacks in canPublishOrEdit do not
                      // arm schedules.
                      canEdit={canPublishEntity ?? canEditEntity}
                      // A blocked publish (a locked Config) refuses NEW schedules
                      // but still allows cancelling one already armed.
                      canArm={!publishBlockedReason}
                      // The cancel endpoint judges on coarse live-entity publish
                      // authority, so a change-aware `canEdit` failing for THIS
                      // revision must not hide the one action still permitted.
                      canCancel={
                        canPublishEntityCoarse ??
                        canPublishEntity ??
                        canEditEntity
                      }
                      canDraft={canDraftOrEdit}
                      // A draft that needs approval sends its date with the
                      // request for review; every other arm saves at once.
                      canArmDraft={
                        serverRights
                          ? !requiresApproval || serverRights.canRequestReview
                          : undefined
                      }
                      onStagedScheduleChange={(staged) => {
                        stagedSchedule.current = staged;
                      }}
                      canBypassApproval={canBypassApproval}
                      requiresApproval={requiresApproval}
                      autopublishOnApproval={autopublishOnApproval}
                      approvalsCoverChange={approvalsCoverFootprint}
                      mutate={mutate}
                    />
                  )}

                {adminBypassAvailable && !publishBlockedReason && (
                  <Box mb="3">
                    <Checkbox
                      label={
                        <span style={{ color: "var(--red-11)" }}>
                          Admin: bypass approval and publish now
                        </span>
                      }
                      weight="regular"
                      value={adminPublish}
                      setValue={(val) => setAdminPublish(!!val)}
                    />
                  </Box>
                )}

                {canSkipSchemaValidation &&
                  schemaBlocked &&
                  !publishBlockedReason && (
                    <Box mb="3">
                      <Checkbox
                        label={
                          <span style={{ color: "var(--red-11)" }}>
                            Admin: bypass schema validation and publish now
                          </span>
                        }
                        weight="regular"
                        value={skipSchemaValidation}
                        setValue={(val) => setSkipSchemaValidation(!!val)}
                      />
                    </Box>
                  )}

                {/* As a to-do list, the list ends in Publish even before
                  anything allows it. */}
                {reviewTodo &&
                  publishPlaceholder &&
                  !publishBlockedReason &&
                  state.submitAction !== "publish" &&
                  state.submitAction !== "request-review" &&
                  !adminBypassAvailable && (
                    <Button disabled style={{ width: "100%" }}>
                      Publish
                    </Button>
                  )}

                {!publishBlockedReason &&
                  (state.submitAction === "publish" ||
                    adminBypassAvailable) && (
                    <Button
                      onClick={
                        state.submitAction === "publish" &&
                        state.ctaEnabled &&
                        canPublishOrEdit
                          ? doSubmit
                          : undefined
                      }
                      loading={submitting && state.submitAction === "publish"}
                      disabled={
                        state.submitAction !== "publish" ||
                        !state.ctaEnabled ||
                        !canPublishOrEdit
                      }
                      icon={state.ctaLocked ? <PiLockSimple /> : undefined}
                      variant={scheduledPending ? "outline" : undefined}
                      style={{ width: "100%" }}
                    >
                      {/* Until the bypass is checked this is the publish to
                        come, not a second Submit for review. */}
                      {scheduledPending
                        ? "Publish now"
                        : state.submitAction === "publish"
                          ? state.ctaLabel
                          : "Publish"}
                    </Button>
                  )}

                <Flex direction="column" gap="2" mt="3">
                  {scheduledPending &&
                    state.submitAction === "publish" &&
                    state.ctaEnabled &&
                    canPublishOrEdit && (
                      <Text size="sm" color="text-mid">
                        Publishes immediately and cancels the schedule
                      </Text>
                    )}
                  {/* First in the stack: a disabled CTA with no reason reads as
                  a bug. */}
                  {!canPublishOrEdit && (
                    <PermissionBlocker>
                      You don&apos;t have permission to publish this draft.
                    </PermissionBlocker>
                  )}

                  {/* Entity-level publish lock (e.g. a locked config). */}
                  {publishBlockedReason && (
                    <Callout status="warning" size="sm">
                      {publishBlockedReason}
                    </Callout>
                  )}

                  {/* A sibling draft's committed lock-others schedule freezes publish. */}
                  {featureLockedBySchedule && !adminPublish && (
                    <Callout status="warning" size="sm">
                      Another draft (Revision {lockingScheduledSibling?.version}
                      ) is scheduled to publish and has locked publishing of
                      other drafts. Cancel that schedule to publish this one.
                    </Callout>
                  )}

                  {submitError && (
                    <ErrorDisplay
                      error={submitError}
                      details={submitErrorDetails}
                      maxLines={12}
                    />
                  )}

                  {!hasChanges && (
                    <Callout status="info" size="sm">
                      No changes to publish. Discard the draft or add changes
                      first.
                    </Callout>
                  )}

                  {!requiresApproval && hasChanges && (
                    <Text size="sm" color="text-mid" as="p">
                      No approval necessary — these changes can be published
                      directly.
                    </Text>
                  )}
                </Flex>
              </Box>
            )}
          </Box>
        )}
      </Box>
    </Box>
  );

  return (
    <Box pt={actionsOnly ? "0" : "4"}>
      {showFixConflicts && mergeResult && !mergeResult.success && (
        <FixRevisionConflictsModal
          revision={revision}
          currentState={currentState as Record<string, unknown>}
          close={() => setShowFixConflicts(false)}
          onRebased={(updated) => selectRevision(updated)}
          mutate={async () => {
            setShowFixConflicts(false);
            await mutate();
          }}
        />
      )}
      {confirmDiscard && (
        <DiscardDraftModal
          trackingEventModalType="discard-revision"
          close={() => setConfirmDiscard(false)}
          discard={async () => {
            await onDiscard(revision.id);
            void refreshNotifications();
          }}
        />
      )}
      {confirmReopen && (
        <ModalStandard
          trackingEventModalType="reopen-revision"
          open={true}
          header="Reopen Revision"
          cta="Reopen"
          close={() => setConfirmReopen(false)}
          submit={async () => {
            await onReopen(revision.id);
          }}
        >
          This will reopen the revision and allow you to make further changes or
          mark it ready for review again.
        </ModalStandard>
      )}

      {actionsOnly ? (
        isActiveDraft && draftActionsColumn
      ) : (
        <>
          {reviewHeader}
          <Flex
            gap="5"
            align="start"
            direction={{ initial: "column-reverse", md: "row" }}
          >
            <Box
              width={{ initial: "100%", md: "auto" }}
              flexGrow={{ initial: "0", md: "1" }}
              style={{ minWidth: 0 }}
            >
              {leftColumn}
            </Box>
            <Box
              width={{ initial: "100%", md: "360px" }}
              minWidth={{ initial: "0", md: "360px" }}
              flexShrink="0"
            >
              {isActiveDraft ? draftActionsColumn : readonlyActionsColumn}
            </Box>
          </Flex>
        </>
      )}
    </Box>
  );
}
