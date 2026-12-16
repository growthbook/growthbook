import {
  EventUser as EventUserType,
  eventUserIdentity,
  eventUserLabel,
  eventUserPersonId,
  revisionActor,
  RampScheduleInterface,
  isActiveDraftStatus,
} from "shared/validators";
import {
  canCommentOnRevisionEntity,
  canDiscardFeatureDraftControl,
  holdsFeatureMoveDestination,
  holdsTargetingDestination,
  NO_ENVIRONMENT_BINDING,
  targetingRefusal,
  withStagedTargeting,
} from "shared/permissions";
import { FeatureInterface } from "shared/types/feature";
import {
  Fragment,
  useState,
  useMemo,
  useRef,
  useCallback,
  useEffect,
} from "react";
import {
  FeatureRevisionInterface,
  MinimalFeatureRevisionInterface,
  RevisionLog,
} from "shared/types/feature-revision";
import {
  autoMerge,
  fillRevisionFromFeature,
  getReviewAuthorityFootprint,
  governingReviewProjectsForFeature,
  getRevisionReviewRequirement,
  liveRevisionFromFeature,
  type ReviewAuthorityFootprint,
  filterEnvironmentsByFeature,
  getEnvsFromRampSchedule,
  isStrandedLiveRevision,
  mergeResultHasChanges,
  getReviewSetting,
  getFeatureAutopublishOnApproval,
  checkIfRevisionNeedsReview,
  evaluatePublishGovernance,
  getLiveChangesSinceBase,
  isPureFeatureArchive,
  isPureFeatureRevert,
  MergeStrategy,
  getRevertRampDetachActions,
} from "shared/util";
import {
  isScheduledPublishPending,
  isScheduledPublishLockActive,
  findPublishLockingScheduledRevision,
  isInReviewCycle,
} from "shared/enterprise";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { FaArrowLeft } from "react-icons/fa";
import {
  PiLockSimple,
  PiLock,
  PiClockFill,
  PiGitMergeBold,
  PiCaretDownBold,
  PiFlaskBold,
} from "react-icons/pi";
import { BsThreeDotsVertical } from "react-icons/bs";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import { format } from "date-fns";
import EventUser from "@/components/Avatar/EventUser";
import { getCurrentUser, useUser } from "@/services/UserContext";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useAuth } from "@/services/auth";
import useOrgSettings from "@/hooks/useOrgSettings";
import {
  getRevisionPublishEnvs,
  getMoveWidenedEnvironments,
  useEnvironments,
  useFeatureExperimentChecklists,
} from "@/services/features";
import { getFutureScheduledStartDate } from "@/services/experiments";
import QaOverridesStartNote from "@/components/Experiment/QaOverrides/QaOverridesStartNote";
import {
  SummaryGrid,
  SummaryRow,
} from "@/components/Experiment/TabbedPage/StartSections";
import { scheduledTime } from "@/components/Experiment/TabbedPage/statusSchedule";
import LinkButton from "@/components/Button";
import Revisionlog, {
  MutateLog,
  REVIEW_ACTIVITY_ACTIONS,
} from "@/components/Reviews/Feature/RevisionLog";
import useApi from "@/hooks/useApi";
import { useFeatureRevisions } from "@/hooks/useFeatureRevisions";
import RevisionLabel from "@/components/Reviews/RevisionLabel";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import {
  useFeatureRevisionDiff,
  featureToFeatureRevisionDiffInput,
  mergeResultToDiffInput,
  revisionToFeatureRevisionDiffInput,
  FeatureRevisionDiffInput,
  FeatureRevisionDiff,
} from "@/hooks/useFeatureRevisionDiff";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import ModalPaged from "@/ui/Modal/Patterns/ModalPaged";
import DiscardDraftModal from "@/components/Reviews/DiscardDraftModal";
import Button from "@/ui/Button";
import Text from "@/ui/Text";
import DatePicker from "@/components/DatePicker";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import NoReviewNote, {
  NoReviewStatus,
} from "@/components/Reviews/NoReviewNote";
import Heading from "@/ui/Heading";
import {
  revisionStatusColor,
  revisionStatusIcon,
  revisionStatusLabel,
} from "@/components/Reviews/RevisionStatusBadge";
import Callout from "@/ui/Callout";
import MarkdownLinks from "@/components/Markdown/MarkdownLinks";
import ErrorDisplay from "@/ui/ErrorDisplay";
import { getErrorDetails } from "@/services/apiCallError";
import Checkbox from "@/ui/Checkbox";
import SelectField from "@/components/Forms/SelectField";
import { useHoldouts } from "@/hooks/useHoldouts";
import {
  ChecklistReadyStatus,
  PreLaunchChecklistForDraftFeature,
} from "@/components/PreLaunchChecklist/PreLaunchChecklist";
import { COMPACT_DIFF_STYLES } from "@/components/AuditHistoryExplorer/CompareAuditEventsUtils";
import {
  ExpandableDiff,
  ExpandableConflict,
  buildRampDiffs,
  DiffContent,
  DiffCommentsProps,
  RevisionCommentSection,
} from "@/components/Reviews/Feature/RevisionDiffUtils";
import {
  buildAnchoredCommentMap,
  REVIEW_SUBTAB_EVENT,
  scrollToLatestRevisionLogEntry,
} from "@/components/Reviews/diffCommentRefs";
import useURLHash from "@/hooks/useURLHash";

// Sub-views of the review surface: "overview" is the conversation-first view
// (notes, human-readable changes, review activity), "changes" is the diff-first
// view (JSON diffs, full edit timeline, inline diff comments).
type ReviewSubTab = "overview" | "changes";
import { useApprovalCoverage } from "@/components/Reviews/useApprovalCoverage";
import DivergenceNotice from "@/components/Reviews/DivergenceNotice";
import NoticeBanner from "@/components/Reviews/NoticeBanner";
import HelperText from "@/ui/HelperText";
import ScheduledPublishFailure from "@/components/Reviews/ScheduledPublishFailure";
import Link from "@/ui/Link";
import PermissionBlocker from "@/ui/PermissionBlocker";
import Metadata from "@/ui/Metadata";
import ReviewCommentPopover from "@/components/Reviews/ReviewCommentPopover";
import { useRefreshNotifications } from "@/components/Notifications/useRefreshNotifications";
import ApprovalStatusBand, {
  type ReviewTodoSummary,
} from "@/components/Reviews/ApprovalStatusBand";
import CommentComposer from "@/components/Comments/CommentComposer";
import {
  DropdownMenu,
  DropdownMenuGroup,
  DropdownMenuItem,
} from "@/ui/DropdownMenu";
import RevertModal from "@/components/Reviews/Feature/RevertModal";
import { previousPublishedFeatureVersion } from "@/components/ReviewRequests/utils";
import {
  checklistReadiness,
  getReviewAndPublishState,
  scheduleToStartLabel,
} from "@/components/Reviews/reviewAndPublishState";
import {
  PersonRow,
  ReviewerVerdictIcon,
} from "@/components/Reviews/ReviewPeople";
import ReviewHeader, {
  ReviewHeaderOtherDraft,
} from "@/components/Reviews/ReviewHeader";
import publishStyles from "@/components/Reviews/PublishCard.module.scss";

const listFormat = new Intl.ListFormat("en", { type: "conjunction" });

export interface Props {
  // The base (live) feature.
  feature: FeatureInterface;
  revisions: FeatureRevisionInterface[];
  // Minimal revision list (up to 200) — used by the revert flow's dropdown.
  revisionList: MinimalFeatureRevisionInterface[];
  // The version currently selected in the URL (?v=). This is the single source
  // of truth for which revision the tab is reviewing: an active draft renders
  // the review/publish flow; any other status renders a read-only review.
  version: number;
  // Update the selected version (writes ?v= to the URL).
  setVersion: (version: number) => void;
  mutate: () => void;
  // Navigate away from the tab (e.g. back to Overview) after publishing or from
  // the empty state.
  onClose?: () => void;
  onPublish?: () => void;
  // Opens the cross-revision compare modal (owned by the feature page).
  onCompareRevisions?: () => void;
  experiments?: ExperimentInterfaceStringDates[];
  rampSchedules?: RampScheduleInterface[];
  // Only the publish actions (merge, approval, schedule, experiments, bypass)
  // for hosts that render the people, status and diff themselves.
  actionsOnly?: boolean;
  // With actionsOnly: the review and conflict notices as to-do rows, the
  // review row worded from this summary.
  reviewTodo?: ReviewTodoSummary | null;
  // With reviewTodo: ends the list in a disabled Publish until it can
  // publish.
  publishPlaceholder?: boolean;
  // With actionsOnly: the host's current description, sent with a request or
  // a publish in place of this section's own copy of the draft.
  description?: string;
  // With actionsOnly: counts the host's requests to publish past review.
  bypassAsked?: number;
  // Offers only a date for the automatic publish, for a host that publishes
  // straight from a summary.
  dateOnly?: boolean;
  // The server's answers for this revision, when the host has them. They
  // replace this section's own predictions.
  serverRights?: {
    canRequestReview: boolean;
    canRecall: boolean;
    canDiscard: boolean;
    canBypassApproval: boolean;
    requiresReview: boolean;
  };
}

// The feature-page "Review & Publish" tab. Consolidates the former DraftModal
// (direct publish), RequestReviewModal (review lifecycle), and
// FeatureFixConflictsModal (rebase / conflict resolution) into a single page
// surface. Conflict resolution and review submission run as focused modals
// launched from the page. CTA/routing decisions come from
// getReviewAndPublishState; the divergence/stale-approval governance comes from
// evaluatePublishGovernance.
export default function ReviewAndPublish({
  feature,
  version,
  setVersion,
  revisions,
  revisionList,
  mutate: mutateFeature,
  onClose,
  onPublish,
  onCompareRevisions,
  experiments: experimentsList,
  rampSchedules,
  actionsOnly = false,
  reviewTodo = null,
  publishPlaceholder = true,
  description,
  bypassAsked = 0,
  dateOnly = false,
  serverRights,
}: Props) {
  const allEnvironments = useEnvironments();
  const environments = filterEnvironmentsByFeature(allEnvironments, feature);
  const envIds = environments.map((e) => e.id);
  const permissionsUtil = usePermissionsUtil();
  const { targetingOptOutProjectIds: targetingOptOut } = useDefinitions();
  // Same shared predicate as the generic tab and both comment endpoints, so
  // Feature Flags can't drift from the other entities.
  const canCommentOnDraft = canCommentOnRevisionEntity(
    permissionsUtil,
    "feature",
    null,
    { project: feature.project },
  );
  const { apiCall } = useAuth();
  const refreshNotifications = useRefreshNotifications();
  const mutate = useCallback(async () => {
    await Promise.all([mutateFeature(), refreshNotifications()]);
  }, [mutateFeature, refreshNotifications]);
  const user = getCurrentUser();
  const {
    users,
    hasCommercialFeature,
    userId,
    name: userName,
    email: userEmail,
  } = useUser();
  const settings = useOrgSettings();
  const { holdoutsMap } = useHoldouts();

  // The tab is driven entirely by the selected version (?v= in the URL). The
  // header's RevisionDropdown determines which revision we're reviewing; this
  // component never silently substitutes a different draft.
  const revision = revisions.find((r) => r.version === version) ?? null;
  const isActiveDraft = !!revision && isActiveDraftStatus(revision.status);
  const isLive = !!revision && revision.version === feature.version;
  const baseRevision = revisions.find(
    (r) => r.version === revision?.baseVersion,
  );
  const liveRevision = revisions.find((r) => r.version === feature.version);

  // Other active drafts, offered as quick navigation in the revision header.
  const otherAttentionDrafts = revisionList
    .filter(
      (r) => isActiveDraftStatus(r.status) && r.version !== revision?.version,
    )
    .sort((a, b) => b.version - a.version);
  // Other active drafts, mapped into the shared ReviewHeader's quick-nav shape.
  const headerOtherDrafts: ReviewHeaderOtherDraft[] = otherAttentionDrafts.map(
    (r) => ({
      key: String(r.version),
      version: r.version,
      title: r.title,
      badge: { version: r.version, status: r.status },
      onNavigate: () => setVersion(r.version),
    }),
  );

  // ── Reviewers (per-user latest verdict) ──
  // Pull the revision log (SWR-deduped against <Revisionlog>'s own fetch) and
  // aggregate the most recent Approved/Requested Changes entry per user. A
  // plain Comment is not a verdict so we don't surface it as a review status.
  // Must be called before any early returns to keep hook order stable.
  const { data: logData, mutate: mutateReviewLog } = useApi<{
    log: RevisionLog[];
  }>(
    revision
      ? `/feature/${feature.id}/${revision.version}/log`
      : `/feature/${feature.id}/0/log`,
    { shouldRun: () => !!revision },
  );
  // Who's behind an identity on this draft, from its stored actors.
  const actorFor = (id: string) =>
    revisionActor(
      {
        createdBy: revision?.createdBy ?? undefined,
        publishedBy: revision?.publishedBy ?? undefined,
        reviews: revision?.reviews,
        activityLog: logData?.log,
      },
      id,
    );
  const nameFor = (id: string) => users.get(id)?.name;
  const { reviewers, approvedAt } = useMemo<{
    reviewers: {
      id: string;
      status: "approved" | "changes-requested";
      timestamp: string;
      // The draft's content changed after this verdict was given (only
      // possible when the org doesn't reset reviews on change — otherwise
      // the verdict would have been cleared server-side).
      stale: boolean;
      user?: EventUserType;
    }[];
    // Timestamp of the most recent *surviving* approval (retractions and
    // recalls invalidate earlier verdicts). Used to quantify how stale an
    // approval is in the divergence notice.
    approvedAt: string | null;
  }>(() => {
    const log = logData?.log;
    const sorted = log
      ? [...log].sort((a, b) =>
          (a.timestamp as unknown as string).localeCompare(
            b.timestamp as unknown as string,
          ),
        )
      : [];
    // Most recent content-mutating entry: anything that isn't conversation /
    // review lifecycle (those are in REVIEW_ACTIVITY_ACTIONS) or a
    // presentation-only edit. Verdicts older than this predate the changes
    // they vouched for.
    const PRESENTATION_ACTIONS = new Set(["edit comment", "edit title"]);
    const lastContentEditAt =
      sorted
        .filter(
          (e) =>
            !REVIEW_ACTIVITY_ACTIONS.has(e.action) &&
            !PRESENTATION_ACTIONS.has(e.action),
        )
        .map((e) => e.timestamp as unknown as string)
        .pop() ?? null;
    const isStale = (ts: string) =>
      (lastContentEditAt ?? null) !== null &&
      new Date(ts).getTime() < new Date(lastContentEditAt as string).getTime();
    const finish = (
      entries: {
        id: string;
        status: "approved" | "changes-requested";
        timestamp: string;
        // The model already demoted this verdict to a "-stale" variant.
        forceStale?: boolean;
        user?: EventUserType;
      }[],
    ) => {
      const approvedTimestamps = entries
        .filter((v) => v.status === "approved" && !v.forceStale)
        .map((v) => v.timestamp)
        .sort();
      return {
        reviewers: entries.map(({ forceStale, ...v }) => ({
          ...v,
          stale: forceStale || isStale(v.timestamp),
        })),
        approvedAt: approvedTimestamps[approvedTimestamps.length - 1] ?? null,
      };
    };

    // Preferred source: the baked `reviews` field. It's authoritative — the
    // server clears it on recall, re-request, and reset-on-change — and it's
    // exactly what `validateFeatureRevision` policy hooks evaluate. Legacy
    // revisions (no baked field yet) fall back to replaying the log below.
    if (revision?.reviews) {
      return finish(
        revision.reviews.map((r) => ({
          id: r.userId,
          // "-stale" variants (verdicts demoted by later content edits) keep
          // their base verdict for display; `finish` re-derives the stale
          // flag from timestamps, which these always trip.
          status:
            r.status === "approved" || r.status === "approved-stale"
              ? ("approved" as const)
              : ("changes-requested" as const),
          forceStale:
            r.status === "approved-stale" ||
            r.status === "changes-requested-stale",
          timestamp: new Date(r.timestamp).toISOString(),
          user: r.user,
        })),
      );
    }

    if (!log) return { reviewers: [], approvedAt: null };
    // Replay the lifecycle chronologically so retractions (Undo Review by
    // the reviewer) and recalls (Recall Review by the author) properly
    // invalidate prior verdicts. Without this, a reviewer who pulls back
    // their approval would still appear listed with the stale verdict.
    const byUser = new Map<
      string,
      {
        status: "approved" | "changes-requested";
        timestamp: string;
        user?: EventUserType;
      }
    >();
    for (const entry of sorted) {
      if (entry.action === "Review Requested") {
        // New cycle wipes prior verdicts.
        byUser.clear();
        continue;
      }
      if (entry.action === "Recall Review") {
        // Author pulled the request — all in-flight verdicts no longer count.
        byUser.clear();
        continue;
      }
      const uid = eventUserIdentity(entry.user ?? null);
      if (!uid) continue;
      const timestamp = entry.timestamp as unknown as string;
      const user = entry.user ?? undefined;
      if (entry.action === "Approved") {
        byUser.set(uid, { status: "approved", timestamp, user });
      } else if (entry.action === "Requested Changes") {
        byUser.set(uid, { status: "changes-requested", timestamp, user });
      } else if (entry.action === "Undo Review") {
        byUser.delete(uid);
      }
    }
    return finish(Array.from(byUser, ([id, v]) => ({ id, ...v })));
  }, [logData, revision]);

  // Whoever most recently submitted a "Review Requested" entry. Drives the
  // header attribution and (together with author/contributor status) gates
  // "Revert to draft".
  const reviewRequest = useMemo(() => {
    const log = logData?.log;
    if (!log) return undefined;
    const sorted = [...log].sort((a, b) =>
      (b.timestamp as unknown as string).localeCompare(
        a.timestamp as unknown as string,
      ),
    );
    for (const entry of sorted) {
      if (entry.action !== "Review Requested") continue;
      const uid = eventUserIdentity(entry.user ?? null);
      if (uid && entry.user) return { id: uid, user: entry.user };
    }
    return undefined;
  }, [logData]);
  const reviewRequesterId = reviewRequest?.id;
  // --- Read-only review (selected version is not an active draft) ----------
  const [revertOpen, setRevertOpen] = useState(false);
  const [confirmReopen, setConfirmReopen] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const liveBaseInput = useMemo(
    () => featureToFeatureRevisionDiffInput(feature),
    [feature],
  );
  const toDiffInput = useCallback(
    (r: FeatureRevisionInterface): FeatureRevisionDiffInput =>
      revisionToFeatureRevisionDiffInput(r, liveBaseInput),
    [liveBaseInput],
  );
  // Read-only diff: the selected (published/live) revision vs. the revision it
  // was based on, i.e. the changes this revision introduced when published.
  const readonlyBaseRevision = revisions.find(
    (r) => r.version === revision?.baseVersion,
  );
  // Stable inputs keep useFeatureRevisionDiff's memo, and the diff viewers
  // below it, from recomputing on every render
  const readonlyBeforeInput = useMemo(
    () =>
      readonlyBaseRevision ? toDiffInput(readonlyBaseRevision) : liveBaseInput,
    [readonlyBaseRevision, toDiffInput, liveBaseInput],
  );
  const readonlyAfterInput = useMemo(
    () => (revision ? toDiffInput(revision) : liveBaseInput),
    [revision, toDiffInput, liveBaseInput],
  );
  const readonlyDiffs = useFeatureRevisionDiff({
    current: readonlyBeforeInput,
    draft: readonlyAfterInput,
  });
  // The previously-published revision to roll back to when viewing the live
  // one, and the one this draft reverts to. Found in the full list, then
  // loaded, since neither is necessarily among the revisions the page has.
  const previousPublishedVersion = useMemo(
    () => previousPublishedFeatureVersion(revisionList, feature.version),
    [revisionList, feature.version],
  );
  const pastRevisions = useFeatureRevisions(feature.id, [
    previousPublishedVersion,
    revision?.revertedFromVersion,
  ]);
  const previousPublishedRevision =
    pastRevisions.get(previousPublishedVersion) ?? null;

  const [strategies, setStrategies] = useState<Record<string, MergeStrategy>>(
    {},
  );
  const [resolveConflicts, setResolveConflicts] = useState(false);
  // Revision notes, sent along with request-review/publish submissions.
  // Derived (not state): notes are edited via the inline Notes composer which
  // persists directly to the API and mutates the revision.
  const comment = (description ?? revision?.comment) || "";
  const [adminPublish, setAdminPublish] = useState(false);
  // A host's request to publish past review: each new count checks the bypass,
  // as does one already raised when this mounts.
  const [bypassSeen, setBypassSeen] = useState(0);
  if (bypassAsked !== bypassSeen) {
    setBypassSeen(bypassAsked);
    setAdminPublish(true);
  }
  const [checklistAcknowledged, setChecklistAcknowledged] = useState(false);
  // ── Unified auto-publish arming ──
  // A revision is "armed" (autoPublishOnApproval) in one of two mutually
  // exclusive modes: publish "when approved" (no date) or "on a specific date"
  // (scheduledPublishAt). The UI is a single checkbox plus a mode selector.
  const [autoPublishArmed, setAutoPublishArmed] = useState(
    !!revision?.autoPublishOnApproval,
  );
  // Null until chosen or armed: then the default follows whether review is needed.
  const [publishMode, setPublishMode] = useState<"approve" | "date" | null>(
    revision && isScheduledPublishPending(revision)
      ? "date"
      : revision?.autoPublishOnApproval
        ? "approve"
        : null,
  );
  const [rebasing, setRebasing] = useState(false);
  const [checklistStepOpen, setExperimentsStep] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitErrorDetails, setSubmitErrorDetails] = useState<string | null>(
    null,
  );
  const failSubmit = (e: unknown, fallback: string) => {
    setSubmitError((e as Error).message || fallback);
    setSubmitErrorDetails(getErrorDetails(e));
  };
  const [secondaryLoading, setSecondaryLoading] = useState<
    "recall" | "undo" | null
  >(null);
  const [secondaryError, setSecondaryError] = useState<string | null>(null);
  const [actionsDropdownOpen, setActionsDropdownOpen] = useState(false);
  // What "Approve and publish" goes on to once the revision is approved.
  const [afterApproval, setAfterApproval] = useState<
    "checklist" | "publish" | null
  >(null);
  // Why an approval that should have fired the armed publish left it unpublished.
  const [armedPublishMissed, setArmedPublishMissed] = useState<string | null>(
    null,
  );
  const doSubmitRef = useRef<() => void>(() => {});
  const revisionLogRef = useRef<MutateLog>(null);

  // ── Scheduled (deferred) publish ──
  const scheduledPending = !!revision && isScheduledPublishPending(revision);
  const [scheduleDate, setScheduleDate] = useState<string>(
    revision?.scheduledPublishAt
      ? new Date(revision.scheduledPublishAt).toISOString()
      : "",
  );
  // The two underlying locks are surfaced as one checkbox + a scope selector
  // (mirrors the "Automatically publish [mode]" control). The scope is its own
  // state so the selector works even while the checkbox is off — picking a
  // scope then only records the preference. lockEdits = enabled; lockOthers =
  // enabled && scope === "feature" (feature scope is the superset).
  const [scheduleLockEnabled, setScheduleLockEnabled] = useState(
    !!revision?.scheduledPublishLockEdits ||
      !!revision?.scheduledPublishLockOthers,
  );
  const [scheduleLockScope, setScheduleLockScope] = useState<
    "draft" | "feature"
  >(revision?.scheduledPublishLockOthers ? "feature" : "draft");
  const scheduleLockEdits = scheduleLockEnabled;
  const scheduleLockOthers =
    scheduleLockEnabled && scheduleLockScope === "feature";
  // Admin-only: dangerously arm the scheduled publish so it fires without the
  // normal approval. Distinct from the "publish now" admin bypass — this one
  // belongs to the schedule and is what gets persisted as scheduledPublishBypassApproval.
  const [scheduleBypassApproval, setScheduleBypassApproval] = useState(
    !!revision?.scheduledPublishBypassApproval,
  );
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  // Once a schedule is armed (persisted), owners/admins see a read-only summary
  // (parity with reviewers) to avoid accidental edits. "Change" flips this on to
  // reveal the editable controls; canceling/unarming flips it back off.
  const [editingSchedule, setEditingSchedule] = useState(false);

  // The revision loads asynchronously and changes on every mutation, so re-sync
  // the unified arming UI whenever the persisted arming changes. Keyed on the
  // persisted field VALUES (not the revision object identity) so an in-progress,
  // not-yet-saved edit isn't clobbered when an auto-save's mutate() returns a new
  // revision object whose values match what we already have. Depending on object
  // identity here caused every checkbox to flicker on each toggle.
  useEffect(() => {
    setAutoPublishArmed(!!revision?.autoPublishOnApproval);
    setPublishMode(
      scheduledPending
        ? "date"
        : revision?.autoPublishOnApproval
          ? "approve"
          : null,
    );
    setScheduleDate(
      revision?.scheduledPublishAt
        ? new Date(revision.scheduledPublishAt).toISOString()
        : "",
    );
    setScheduleLockEnabled(
      !!revision?.scheduledPublishLockEdits ||
        !!revision?.scheduledPublishLockOthers,
    );
    setScheduleLockScope(
      revision?.scheduledPublishLockOthers ? "feature" : "draft",
    );
    setScheduleBypassApproval(!!revision?.scheduledPublishBypassApproval);
  }, [
    revision?.autoPublishOnApproval,
    revision?.scheduledPublishAt,
    revision?.scheduledPublishLockEdits,
    revision?.scheduledPublishLockOthers,
    revision?.scheduledPublishBypassApproval,
    scheduledPending,
  ]);

  // Collapse back to the read-only schedule summary when switching revisions.
  // Keyed on version only (not every mutation) so an in-progress edit isn't
  // collapsed when an auto-saved schedule change re-fetches the revision.
  useEffect(() => {
    setEditingSchedule(false);
  }, [feature.id, revision?.version]);

  // Revision-local choices (admin bypass, conflict strategies, open dialogs,
  // errors) must not follow the viewer to a different revision. Keyed by
  // feature id AND version — version alone reads as "same revision" across
  // two different features. Only on a change, not on mount, where there's
  // nothing to reset and a bypass asked for on mount must stand.
  const choicesFor = useRef(`${feature.id}:${revision?.version}`);
  useEffect(() => {
    const key = `${feature.id}:${revision?.version}`;
    if (choicesFor.current === key) return;
    choicesFor.current = key;
    setAdminPublish(false);
    setStrategies({});
    setResolveConflicts(false);
    setExperimentsStep(false);
    setAfterApproval(null);
    setArmedPublishMissed(null);
    setSubmitError(null);
    setRevertOpen(false);
    setConfirmReopen(false);
    setConfirmDiscard(false);
  }, [feature.id, revision?.version]);

  // ── Sub-tabs ──
  // "Overview" (human-readable changes + review activity) vs "Changes" (JSON
  // diffs + full timeline). Reflected in the URL hash as `#review,overview` /
  // `#review,changes` so the view is deep-linkable. With no explicit sub-tab in
  // the URL, a revision in review defaults to Changes so reviewers land on the
  // diff; otherwise Conversation. (Mirrors the generic Review & Publish tab.)
  const [urlHash, setUrlHash] = useURLHash();
  const subTabHash = urlHash?.split(",")[1];
  const subTab: ReviewSubTab =
    subTabHash === "changes"
      ? "changes"
      : subTabHash === "overview"
        ? "overview"
        : revision?.status === "pending-review" ||
            revision?.status === "changes-requested"
          ? "changes"
          : "overview";
  const setSubTab = useCallback(
    (t: ReviewSubTab) => {
      setUrlHash(t === "changes" ? "review,changes" : "review,overview");
    },
    [setUrlHash],
  );
  // Diff-ref widgets broadcast a sub-tab request before scrolling (their
  // line-level targets only exist on the Changes tab).
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail === "overview" || detail === "changes") setSubTab(detail);
    };
    window.addEventListener(REVIEW_SUBTAB_EVENT, handler);
    return () => window.removeEventListener(REVIEW_SUBTAB_EVENT, handler);
  }, [setSubTab]);

  // ── Diff comment anchors ──
  // Comments whose markdown carries a visible ref token (`diff:rules:R12`)
  // resolve to markers in the JSON diff gutters. Both log consumers (the
  // timeline and the reviewers widget) share the SWR key, so one mutate
  // refreshes everything.
  const diffCommentAnchors = useMemo(
    () => buildAnchoredCommentMap(logData?.log ?? []),
    [logData],
  );
  const mutateAllLogs = useCallback(async () => {
    await mutateReviewLog();
    await revisionLogRef.current?.mutateLog();
  }, [mutateReviewLog]);
  const diffComments = useMemo<DiffCommentsProps>(
    () => ({
      anchors: diffCommentAnchors,
      // New comments only on active drafts, gated by canCommentOnRevisionEntity
      // (comment, draft, or review authority). Existing markers stay visible
      // (read-only) on published / discarded revisions and for callers without
      // that authority.
      onSubmitNew:
        isActiveDraft && revision && canCommentOnDraft
          ? async (text: string) => {
              await apiCall(
                `/feature/${feature.id}/${revision.version}/comment`,
                { method: "POST", body: JSON.stringify({ comment: text }) },
              );
              await mutateAllLogs();
              scrollToLatestRevisionLogEntry();
            }
          : undefined,
    }),
    [
      diffCommentAnchors,
      isActiveDraft,
      revision,
      canCommentOnDraft,
      apiCall,
      feature.id,
      mutateAllLogs,
    ],
  );

  // Raw merge state — no client-side conflict resolutions applied. Drives all
  // page-level UI (divergence notice, publish gating, state machine) and the
  // publish/request payloads: the page must keep treating the draft as
  // conflicted until a rebase is actually persisted server-side.
  const mergeResult = useMemo(() => {
    if (!revision || !baseRevision || !liveRevision) return null;
    return autoMerge(
      liveRevisionFromFeature(liveRevision, feature),
      fillRevisionFromFeature(baseRevision, feature),
      revision,
      envIds,
      {},
    );
  }, [revision, baseRevision, liveRevision, envIds, feature]);

  // Derived the way the server derives it, so the UI agrees with the refusal.
  // "any" while loading — optimism here risks a late refusal, nothing worse.
  const reviewFootprint: ReviewAuthorityFootprint = useMemo(() => {
    if (!revision || !baseRevision || !liveRevision) return { scope: "any" };
    return getReviewAuthorityFootprint({
      revision,
      bases: [
        { ...liveRevision, ...liveRevisionFromFeature(liveRevision, feature) },
        fillRevisionFromFeature(baseRevision, feature),
      ],
      allEnvironments: envIds,
      settings,
      governingProjects: governingReviewProjectsForFeature({
        feature,
        revision,
        settings,
      }),
    });
  }, [revision, baseRevision, liveRevision, feature, envIds, settings]);

  // Against LIVE, filled, because a different base selects different rules.
  const reviewRequirement = useMemo(() => {
    if (!revision || !liveRevision) return null;
    return getRevisionReviewRequirement({
      feature,
      baseRevision: {
        ...liveRevision,
        ...liveRevisionFromFeature(liveRevision, feature),
      },
      revision,
      orgEnvironments: environments,
      settings,
      requireApprovalsLicensed: hasCommercialFeature("require-approvals"),
    });
  }, [
    revision,
    liveRevision,
    feature,
    environments,
    settings,
    hasCommercialFeature,
  ]);

  const reviewRules = useMemo(
    () => reviewRequirement?.rules ?? [],
    [reviewRequirement],
  );
  const approverProjects = useMemo(
    () => reviewRequirement?.approverProjects ?? [],
    [reviewRequirement],
  );
  const governingRules = useMemo(
    () => reviewRequirement?.governing ?? [],
    [reviewRequirement],
  );

  const {
    insufficientApprovers,
    insufficientApproverReasons,
    uncoveredFootprintEnvs,
    approvalsCoverFootprint,
    hasUncoveredApproval,
    requiredTeams,
    requiredProjects,
  } = useApprovalCoverage({
    reviewers,
    footprint: reviewFootprint,
    envIds,
    model: "feature",
    projects: feature.project ? [feature.project] : [],
    reviewRules,
    approverProjects,
    governingRules,
  });

  // An open revert draft also removes the ramps its target predates; they show
  // and count as changes like the draft's own ramp removals.
  const revertDraftTargetVersion =
    revision &&
    revision.status !== "published" &&
    revision.status !== "discarded"
      ? revision.revertedFrom
      : undefined;
  const revertDraftTarget = useFeatureRevisions(feature.id, [
    revertDraftTargetVersion,
  ]).get(revertDraftTargetVersion);
  const revertDraftDetaches = useMemo(
    () =>
      revertDraftTarget
        ? getRevertRampDetachActions(
            feature.id,
            revertDraftTarget,
            rampSchedules ?? [],
          )
        : [],
    [feature.id, revertDraftTarget, rampSchedules],
  );

  // Fall back to all applicable environments until the merge footprint is known.
  const affectedRevisionEnvs = useMemo(() => {
    if (!mergeResult?.success) return envIds;
    return getRevisionPublishEnvs({
      liveFeature: feature,
      changes: mergeResult.result,
      // A staged project/targeting move makes destination-only envs applicable;
      // widen the universe so the control gates on them, matching the endpoint.
      environments: getMoveWidenedEnvironments({
        feature,
        changes: mergeResult.result,
        allEnvironments,
      }),
      holdoutsMap,
      // Ramp actions ride the revision, not the merge result, so pass them
      // explicitly — the endpoint counts their reach either way.
      rampActions: [...(revision?.rampActions ?? []), ...revertDraftDetaches],
      rampSchedules,
    });
  }, [
    revertDraftDetaches,
    rampSchedules,
    mergeResult,
    envIds,
    feature,
    allEnvironments,
    holdoutsMap,
    revision?.rampActions,
  ]);

  // Strategies-applied preview for the Resolve Conflicts modal. Becomes
  // successful once every conflict has a chosen strategy, which enables the
  // modal's Next → Review Changes → Update Draft flow and forms the rebase
  // payload. Never leaks into page-level state — only the persisted rebase
  // clears the conflict for the rest of the surface.
  const resolvedMergeResult = useMemo(() => {
    if (!revision || !baseRevision || !liveRevision) return null;
    return autoMerge(
      liveRevisionFromFeature(liveRevision, feature),
      fillRevisionFromFeature(baseRevision, feature),
      revision,
      envIds,
      strategies,
    );
  }, [revision, baseRevision, liveRevision, envIds, strategies, feature]);

  const canAdminPublish =
    serverRights?.canBypassApproval ??
    permissionsUtil.canBypassFlagApprovalChecks(feature, "feature");
  const featureLockedByRamp =
    rampSchedules?.some(
      (rs) => rs.lockdownConfig?.mode === "locked" && rs.status === "running",
    ) ?? false;
  // Parallel to the ramp lock: another draft of this feature has a pending
  // scheduled publish that locks publishing of other drafts. Blocks publishing
  // THIS revision (the scheduled sibling is excluded so it can still publish).
  const lockingScheduledSibling = findPublishLockingScheduledRevision(
    revisionList,
    revision?.version,
  );
  const featureLockedBySchedule = !!lockingScheduledSibling;

  const requireReviewSettings = settings?.requireReviews;
  const reviewSetting = Array.isArray(requireReviewSettings)
    ? getReviewSetting(requireReviewSettings, feature)
    : undefined;
  const isBlockedContributor =
    reviewSetting?.blockSelfApproval &&
    (revision?.contributors ?? []).some((id) => id === user?.id);
  const draftAuthorId = eventUserPersonId(revision?.createdBy ?? null);
  // The whole review cycle accepts verdicts, "approved" included (matching the
  // server): an approval that doesn't satisfy coverage or a required team must
  // not lock out the one that would.
  const canReview =
    isInReviewCycle(revision?.status) &&
    draftAuthorId !== user?.id &&
    permissionsUtil.canReviewFeatureDrafts(
      feature,
      reviewFootprint,
      approverProjects,
    );
  // Advancing a draft takes draft authority, or revert/delete authority over a
  // draft that only does what they cover (or one the caller authored). The
  // client goes on provenance alone; the server re-verifies purity.
  // Unbound, not every environment: advancing a draft publishes nothing, and
  // the server asks the same way (`featureDraftAuthority`).
  const hasRevertAuthority = permissionsUtil.canRevertFeature(
    feature,
    NO_ENVIRONMENT_BINDING,
  );
  const hasDeleteAuthority = permissionsUtil.canDeleteFeature(
    feature,
    NO_ENVIRONMENT_BINDING,
  );
  const authoredDraft =
    !!userId &&
    (draftAuthorId === userId ||
      (revision?.contributors ?? []).includes(userId));
  // The same predicates the server enforces, so the client can't offer an
  // action the server then refuses.
  const revertedFrom = pastRevisions.get(revision?.revertedFromVersion);
  const revertTargetRevision =
    revertedFrom?.status === "published" ? revertedFrom : undefined;
  const draftStagesRevert =
    !!revision &&
    !!revertTargetRevision &&
    isPureFeatureRevert({
      feature,
      draft: revision,
      target: revertTargetRevision,
    });
  // Mirrors the server's `isArchiveTransition`: only an ACTIVE flag being
  // archived counts, else any draft on an archived flag looks like an archive.
  const draftStagesArchive =
    !!revision && isPureFeatureArchive({ feature, draft: revision });
  const canAdvanceDraft =
    serverRights?.canRequestReview ??
    (permissionsUtil.canEditFeatureDrafts(feature) ||
      (authoredDraft && (hasRevertAuthority || hasDeleteAuthority)) ||
      (hasRevertAuthority && draftStagesRevert) ||
      (hasDeleteAuthority && draftStagesArchive));

  const autopublishOnApproval =
    getFeatureAutopublishOnApproval(requireReviewSettings, feature) &&
    hasCommercialFeature("require-approvals");
  const revisionAutoPublishArmed = !!revision?.autoPublishOnApproval;

  const isReviewRequester =
    !!userId && !!reviewRequesterId && userId === reviewRequesterId;

  // Schedule authority, the way the schedule endpoints compute it: publish over
  // the environments this draft reaches AND over the project it would land in.
  const holdsSchedulePublish =
    permissionsUtil.canPublishFeature(feature, affectedRevisionEnvs) &&
    holdsFeatureMoveDestination(
      permissionsUtil,
      feature,
      revision?.metadata?.project,
      affectedRevisionEnvs,
    ) &&
    holdsTargetingDestination({
      permissions: permissionsUtil,
      optedOut: targetingOptOut,
      existing: feature,
      proposed: withStagedTargeting(feature, revision?.metadata),
    });

  const experimentsMap = useMemo<
    Map<string, ExperimentInterfaceStringDates>
  >(() => {
    if (!experimentsList) return new Map();
    return new Map(experimentsList.map((exp) => [exp.id, exp]));
  }, [experimentsList]);

  const { experiments, immediateStartExperiments, scheduledExperiments } =
    useFeatureExperimentChecklists({
      feature,
      revision: revision ?? undefined,
      experimentsMap,
    });

  // An armed publish starts the experiments the draft is set to, but can't
  // leave one unstarted: a draft that would is armed through its start instead.
  const launchesExperiments = experiments.some(
    (e) =>
      !(revision?.experimentActions ?? []).some(
        (a) => a.mode === "start" && a.experimentId === e.id,
      ),
  );
  const hasScheduledRevisions = hasCommercialFeature("scheduled-revisions");
  // On the full page, arming a draft rides request-review, so it needs draft
  // authority too.
  const canArmSchedule =
    holdsSchedulePublish &&
    !launchesExperiments &&
    (actionsOnly ||
      revision?.status !== "draft" ||
      permissionsUtil.canEditFeatureDrafts(feature));
  // Only while an approval is still needed; once it can publish, Publish does that.
  const canArmWhenApproved =
    autopublishOnApproval &&
    canArmSchedule &&
    (revision?.status !== "approved" || !approvalsCoverFootprint);
  // The server takes a date on a draft that needs review only once it's
  // submitted, or with the bypass. The full page sends it with its own submit.
  const dateWaitsOnReview =
    revision?.status === "draft" && !!serverRights?.requiresReview;
  const canArmOnDate =
    canArmSchedule && (!dateWaitsOnReview || canAdminPublish);
  const offerWhenApproved = canArmWhenApproved && !dateOnly;
  // A persisted "when approved" arm shows as itself, even where it can't be re-armed.
  const armedWhenApproved = revisionAutoPublishArmed && !scheduledPending;

  // A schedule armed by an admin via the bypass-approval override is locked:
  // nobody (not even the arming admin) can edit it inline — it can only be
  // canceled and re-armed. Anyone with publish authority may cancel it, which
  // clears the bypass flag (reverts the admin override).
  const scheduleArmedByAdmin =
    scheduledPending && !!revision?.scheduledPublishBypassApproval;
  const canCancelAdminSchedule = scheduleArmedByAdmin && holdsSchedulePublish;

  // Disarming an already-armed no-date schedule survives the gates on ARMING
  // (org setting off, licence lapsed, draft ownership) — the endpoint asks for
  // publish authority alone on the way out, and hiding the checkbox would block
  // exactly the disarm that's needed. Same term as the shared
  // ScheduledPublishControl.
  const canDisarmWhenApproved =
    revisionAutoPublishArmed && holdsSchedulePublish;

  const canManageAutoPublish =
    canArmWhenApproved || canArmOnDate || canDisarmWhenApproved;
  // Admin-armed schedules render read-only for everyone, so route them through
  // the read-only card (with an optional Cancel) rather than the editable/owner
  // controls.
  const showAutoPublishReadonly =
    (revisionAutoPublishArmed && !canManageAutoPublish) || scheduleArmedByAdmin;
  // The read-only card (with Cancel + Change) is reserved for a dated schedule,
  // guarding against accidental edits. "Auto-publish when approved" is just a
  // toggle, so owners keep the plain editable checkbox.
  const showAutoPublishEditable =
    canManageAutoPublish &&
    !scheduleArmedByAdmin &&
    (!scheduledPending || editingSchedule);
  const showManagerScheduleReadonly =
    canManageAutoPublish &&
    scheduledPending &&
    !editingSchedule &&
    !scheduleArmedByAdmin;

  // Status card for a dated schedule. Used by both reviewer and owner views so
  // they read identically; onChange/onCancel are omitted for viewers.
  const renderScheduleCard = ({
    onChange,
    onCancel,
    note,
  }: {
    onChange?: () => void;
    onCancel?: () => void;
    note?: string;
  }) => {
    if (!revision || !scheduledPending || !revision.scheduledPublishAt)
      return null;
    // Locks take effect only once approved; until then they're pending.
    const lockActive = isScheduledPublishLockActive(revision);
    const lockEdits = !!revision.scheduledPublishLockEdits;
    const lockOthers = !!revision.scheduledPublishLockOthers;
    const hasLocks = lockEdits || lockOthers;
    // Entity-agnostic, explicit wording shared with ScheduledPublishControl so
    // both surfaces read identically: lockEdits freezes this draft's edits,
    // lockOthers freezes publishing of the feature's other drafts.
    const lockTargets =
      lockOthers && lockEdits
        ? "this draft and other drafts of this feature"
        : lockOthers
          ? "other drafts of this feature"
          : "this draft";
    return (
      <NoticeBanner
        compact={dateOnly}
        icon={<PiClockFill />}
        iconColor="violet"
        title={dateOnly ? "Scheduled" : "Scheduled to publish"}
        body={
          <>
            {format(new Date(revision.scheduledPublishAt as Date), "PPp")}
            {lockActive ? "" : " · pending approval"}
          </>
        }
        footer={
          <>
            {hasLocks && (
              <HelperText status="warning" size="sm" icon={<PiLock />} mt="2">
                {lockActive ? "Locks " : "Will lock "}
                {lockTargets}
              </HelperText>
            )}
            {revision.scheduledPublishLastError && (
              <HelperText status="error" size="sm" mt="2">
                Publish is stuck and keeps retrying:{" "}
                {revision.scheduledPublishLastError}
              </HelperText>
            )}
            {note && (
              <HelperText status="info" size="sm" mt="2">
                {note}
              </HelperText>
            )}
          </>
        }
        action={
          dateOnly && (onChange || onCancel) ? (
            <Flex gap="4" align="center">
              {onCancel && (
                <Button
                  size="sm"
                  variant="ghost"
                  color="red"
                  disabled={savingSchedule}
                  onClick={onCancel}
                >
                  Cancel
                </Button>
              )}
              {onChange && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={savingSchedule}
                  onClick={onChange}
                >
                  Change
                </Button>
              )}
            </Flex>
          ) : onChange || onCancel ? (
            <Flex gap="3" align="center">
              {onCancel && (
                <Button
                  variant="ghost"
                  color="red"
                  disabled={savingSchedule}
                  onClick={onCancel}
                >
                  Cancel schedule
                </Button>
              )}
              {onChange && (
                <Button
                  variant="outline"
                  disabled={savingSchedule}
                  onClick={onChange}
                >
                  Change
                </Button>
              )}
            </Flex>
          ) : undefined
        }
      />
    );
  };

  const liveChanges = useMemo(() => {
    if (!liveRevision || !baseRevision) return [];
    return getLiveChangesSinceBase(
      liveRevisionFromFeature(liveRevision, feature),
      fillRevisionFromFeature(baseRevision, feature),
      envIds,
    );
  }, [liveRevision, baseRevision, feature, envIds]);

  const governance = useMemo(() => {
    if (!revision || !mergeResult) return null;
    return evaluatePublishGovernance({
      revisionStatus: revision.status,
      baseVersion: revision.baseVersion,
      liveVersion: feature.version,
      mergeSuccess: mergeResult.success,
      liveChanges,
      approvedBaseVersion: revision.approvedBaseVersion ?? null,
      requireRebaseBeforePublish: !!settings?.requireRebaseBeforePublish,
    });
  }, [revision, mergeResult, feature.version, liveChanges, settings]);

  // How many revisions were published after the point this draft was
  // approved against. Quantifies the stale-approval notice ("live has
  // advanced 2 revisions since"). Null for legacy approvals that predate
  // approvedBaseVersion tracking.
  const revisionsSinceApproval = useMemo<number | null>(() => {
    const approvedBase = revision?.approvedBaseVersion ?? null;
    if (approvedBase === null) return null;
    return revisionList.filter(
      (r) =>
        r.status === "published" &&
        r.version > approvedBase &&
        r.version <= feature.version,
    ).length;
  }, [revisionList, revision, feature.version]);

  // The draft's saved choice, held locally while a change saves.
  const savedStartIds = useMemo(
    () =>
      (revision?.experimentActions ?? [])
        .filter((a) => a.mode === "start")
        .map((a) => a.experimentId)
        .sort()
        .join(","),
    [revision?.experimentActions],
  );
  const [startOverrides, setStartOverrides] = useState<Map<string, boolean>>(
    new Map(),
  );
  useEffect(() => {
    setStartOverrides(new Map());
  }, [savedStartIds]);
  const selectedExperiments = useMemo(() => {
    const saved = new Set(savedStartIds ? savedStartIds.split(",") : []);
    return new Set(
      experiments
        .map((e) => e.id)
        .filter((id) => startOverrides.get(id) ?? saved.has(id)),
    );
  }, [experiments, savedStartIds, startOverrides]);
  const [startSaveError, setStartSaveError] = useState<string | null>(null);
  const canSetExperimentStarts =
    !!revision &&
    isActiveDraftStatus(revision.status) &&
    permissionsUtil.canEditFeatureDrafts(feature);
  const setExperimentStart = async (experimentId: string, start: boolean) => {
    if (!revision) return;
    setStartSaveError(null);
    setChecklistAcknowledged(false);
    setStartOverrides((prev) => new Map(prev).set(experimentId, start));
    try {
      await apiCall(
        `/feature/${feature.id}/${revision.version}/experiment-start`,
        {
          method: "PUT",
          body: JSON.stringify({ experimentId, start }),
        },
      );
      await mutate();
    } catch (e) {
      setStartOverrides((prev) => {
        const next = new Map(prev);
        next.delete(experimentId);
        return next;
      });
      setStartSaveError(e instanceof Error ? e.message : String(e));
    }
  };

  // Saved on the starts, so a publish with nobody at the button knows of it.
  const savedSkipChecklist =
    selectedExperiments.size > 0 &&
    [...selectedExperiments].every((id) =>
      revision?.experimentActions?.some(
        (a) => a.experimentId === id && a.skipChecklist,
      ),
    );
  const skipsChecklist = checklistAcknowledged || savedSkipChecklist;
  const saveSkipChecklist = async (skipChecklist: boolean) => {
    if (!revision || skipChecklist === savedSkipChecklist) return;
    for (const experimentId of selectedExperiments) {
      await apiCall(
        `/feature/${feature.id}/${revision.version}/experiment-start`,
        {
          method: "PUT",
          body: JSON.stringify({ experimentId, start: true, skipChecklist }),
        },
      );
    }
  };
  const setSkipsChecklist = async (value: boolean) => {
    setStartSaveError(null);
    setChecklistAcknowledged(value);
    if (value || !savedSkipChecklist) return;
    try {
      await saveSkipChecklist(false);
      await mutate();
    } catch (e) {
      setStartSaveError(e instanceof Error ? e.message : String(e));
    }
  };

  const selectedImmediateCount = immediateStartExperiments.filter((e) =>
    selectedExperiments.has(e.id),
  ).length;
  const selectedScheduledCount = scheduledExperiments.filter((e) =>
    selectedExperiments.has(e.id),
  ).length;
  const onlyScheduledSelected =
    selectedImmediateCount === 0 && selectedScheduledCount > 0;
  const scheduledStartDays = new Set(
    scheduledExperiments
      .filter((e) => selectedExperiments.has(e.id))
      .map((e) => getFutureScheduledStartDate(e))
      .flatMap((date) => (date ? [format(date, "MMM d")] : [])),
  );
  const scheduledStartDay =
    scheduledStartDays.size === 1 ? [...scheduledStartDays][0] : null;

  // Only the experiments going out with this publish have checklists to show.
  const hasChecklistStep = selectedExperiments.size > 0;
  // In the review tab the checklists show beside the choice, which stays open
  // to change; the full page steps to them in place of its changes column.
  const experimentsStep = actionsOnly ? hasChecklistStep : checklistStepOpen;
  const unstartedExperiments = experiments.filter(
    (e) => !selectedExperiments.has(e.id),
  );

  const [checklistStatuses, setChecklistStatuses] = useState<
    Record<string, ChecklistReadyStatus>
  >({});
  const resetChecklists = useCallback(() => {
    setChecklistStatuses({});
    setChecklistAcknowledged(false);
  }, []);
  const toggleChecklistStep = useCallback(
    (open: boolean) => {
      resetChecklists();
      setExperimentsStep(open);
    },
    [resetChecklists],
  );
  useEffect(() => {
    resetChecklists();
  }, [version, resetChecklists]);
  const handleChecklistReady = useCallback(
    (expId: string, status: ChecklistReadyStatus) => {
      setChecklistAcknowledged(false);
      setChecklistStatuses((prev) => ({ ...prev, [expId]: status }));
    },
    [],
  );
  const {
    loading: checklistLoading,
    blocked: checklistBlocked,
    incomplete: checklistIncomplete,
  } = checklistReadiness(selectedExperiments, checklistStatuses);

  const currentRevisionData = liveBaseInput;
  // Three modes, picked by what's available:
  //  - merge success: diff against the merged result (what publish would do).
  //    `draftDiffInput` is intentionally sparse — only fields the merge
  //    touched — so the sectional diff above reflects net intent.
  //  - merge conflict: the merged result isn't computable yet, so fall back
  //    to the raw draft revision so reviewers can still see what's at stake
  //    (draft vs live, with conflicting items marked by the conflict modal).
  //  - no revision: shouldn't happen at this point, but keep a no-op shape.
  const draftDiffInput: FeatureRevisionDiffInput = useMemo(
    () =>
      mergeResult?.success
        ? mergeResultToDiffInput(mergeResult.result, currentRevisionData)
        : revision
          ? revisionToFeatureRevisionDiffInput(revision, currentRevisionData)
          : currentRevisionData,
    [mergeResult, revision, currentRevisionData],
  );
  const resultDiffs = useFeatureRevisionDiff({
    current: currentRevisionData,
    draft: draftDiffInput,
  });
  // Preview diffs for the conflict modal's "Review Changes" step: what the
  // draft will contain once the chosen resolutions are applied and the
  // rebase runs.
  const resolvedDraftDiffInput: FeatureRevisionDiffInput = useMemo(
    () =>
      resolvedMergeResult?.success
        ? mergeResultToDiffInput(
            resolvedMergeResult.result,
            currentRevisionData,
          )
        : draftDiffInput,
    [resolvedMergeResult, draftDiffInput, currentRevisionData],
  );
  const resolvedResultDiffs = useFeatureRevisionDiff({
    current: currentRevisionData,
    draft: resolvedDraftDiffInput,
  });
  // For the whole-object "Raw JSON" view we need a complete object, otherwise
  // sparse merge-result fields look like deletions — layer the diff input
  // over the current revision so unchanged fields are present on both sides.
  const draftRawAfter = { ...currentRevisionData, ...draftDiffInput };

  const rampDiffs = useMemo(
    () =>
      revision
        ? buildRampDiffs({
            feature,
            revision,
            rampSchedules,
            holdoutsMap,
            revertDetaches: revertDraftDetaches,
          })
        : [],
    [feature, revision, rampSchedules, holdoutsMap, revertDraftDetaches],
  );

  const onUpdateFromLive = async () => {
    if (!revision || !mergeResult?.success) return;
    setSubmitError(null);
    setRebasing(true);
    try {
      await apiCall(`/feature/${feature.id}/${revision.version}/rebase`, {
        method: "POST",
        body: JSON.stringify({
          mergeResultSerialized: JSON.stringify(mergeResult),
          strategies: {},
        }),
      });
      await mutate();
    } catch (e) {
      await mutate();
      failSubmit(e, "Failed to update from live");
    } finally {
      setRebasing(false);
    }
  };

  const pageWrapper = (children: React.ReactNode) =>
    actionsOnly ? (
      <>{children}</>
    ) : (
      <Box className="contents container-fluid pagecontents">{children}</Box>
    );

  // Narrow, the actions column goes above the changes.
  const columns = (main: React.ReactNode, actions: React.ReactNode) => (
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
        {main}
      </Box>
      <Box
        width={{ initial: "100%", md: "360px" }}
        minWidth={{ initial: "0", md: "360px" }}
        flexShrink="0"
      >
        {actions}
      </Box>
    </Flex>
  );

  // After a reviewer chooses "Approve and publish", go on to the pre-launch
  // checklist or the publish once the revision is approved: at once if it
  // already was, since re-approving changes no status to wait for.
  useEffect(() => {
    if (!afterApproval || revision?.status !== "approved") return;
    setAfterApproval(null);
    if (afterApproval === "checklist") {
      toggleChecklistStep(true);
    } else {
      doSubmitRef.current();
    }
  }, [afterApproval, revision?.status, toggleChecklistStep]);

  // The selected version doesn't exist yet (still loading) or ?v= is invalid.
  if (!revision) {
    if (actionsOnly) return null;
    return pageWrapper(
      <Callout status="info">
        Select a revision from the dropdown above to review.
        {onClose && (
          <Box mt="2">
            <Button color="inherit" variant="soft" onClick={() => onClose()}>
              Back to Overview
            </Button>
          </Box>
        )}
      </Callout>,
    );
  }

  // ── Shared left column (both the draft flow and the read-only review).
  // Overview: notes + height-capped human-readable changes + the review
  // activity timeline. Changes: JSON/Full JSON diffs (with the comment
  // gutter) + the full edit timeline. Both end with the comment composer. ──
  const renderLeftColumn = (
    diffs: FeatureRevisionDiff[],
    raw: { before: unknown; after: unknown },
    // Read-only and locked revisions have no retractable verdict.
    canRetractVerdict = false,
  ) => (
    <>
      {subTab === "overview" && (
        <RevisionCommentSection
          featureId={feature.id}
          versions={[
            {
              version: revision.version,
              revisionComment: revision.comment,
              title: revision.title,
            },
          ]}
          isDraft={isActiveDraft}
          canEdit={permissionsUtil.canEditFeatureDrafts(feature)}
          onSaved={mutate}
        />
      )}

      <Box className="appbox" mb="0">
        {subTab === "overview" ? (
          <DiffContent
            diffs={diffs}
            feature={feature}
            outOfOrderWarning={false}
            raw={raw}
            variant="card"
            formats={["formatted"]}
            collapsedMaxHeight={250}
            // Strictly human-readable: no JSON fallback, no export button —
            // both live on the Changes tab.
            jsonFallback={false}
            showCopyAs={false}
          />
        ) : (
          <DiffContent
            diffs={diffs}
            feature={feature}
            outOfOrderWarning={false}
            raw={raw}
            variant="card"
            formats={["json", "raw"]}
            diffComments={diffComments}
            // The Conversation tab already carries the summary heading + badges;
            // here we go straight to the diffs.
            showSummaryHeader={false}
          />
        )}
      </Box>

      {/* The timeline's vertical line runs straight out of the bottom of
            the summary card above (no gap, no separator). */}
      <Box mb="4">
        <Revisionlog
          feature={feature}
          revision={revision}
          ref={revisionLogRef}
          onRevisionMutate={mutate}
          // Same gate the generic timeline passes.
          canRetractVerdict={canRetractVerdict}
          uncoveredApproverReasons={insufficientApproverReasons}
          // Overview foregrounds the conversation: comments, verdicts, and
          // lifecycle events. Granular content-edit entries collapse into
          // per-run "N other events" toggles.
          collapseFilter={
            subTab === "overview"
              ? (l) => REVIEW_ACTIVITY_ACTIONS.has(l.action)
              : undefined
          }
        />

        {/* Composer sits below the timeline — entries are chronological
              (newest at the bottom), so new comments appear right above it.
              Your avatar + an "Add a comment" header sit above the input,
              aligned with the timeline's comment cards. */}
        {isActiveDraft && canCommentOnDraft && (
          <Flex align="start" gap="3" mt="4">
            <Box flexShrink="0">
              <EventUser
                user={{
                  type: "dashboard",
                  id: userId || "",
                  name: userName || "",
                  email: userEmail || "",
                }}
                display="avatar"
                size="md"
              />
            </Box>
            <Box flexGrow="1" style={{ minWidth: 0 }}>
              {/* Fixed-height row matching the 32px md avatar so the label
                    centers against it */}
              <Flex align="center" style={{ height: 32 }}>
                <Heading as="h4" size="sm" mb="0">
                  Add a comment
                </Heading>
              </Flex>
              <CommentComposer
                placeholder="Leave a comment…"
                mentions
                onSubmit={async (comment) => {
                  await apiCall(
                    `/feature/${feature.id}/${revision.version}/comment`,
                    {
                      method: "POST",
                      body: JSON.stringify({ comment }),
                    },
                  );
                  await mutateAllLogs();
                  scrollToLatestRevisionLogEntry();
                }}
              />
            </Box>
          </Flex>
        )}
      </Box>
    </>
  );

  // Contributor IDs (author + everyone whose edits touched the revision).
  // Hoisted above the read-only branch so both the draft flow and the
  // read-only column can render the same Contributors / Reviewers widgets.
  // API keys use standard author UI; system actors keep "Generated by".
  const apiKeyCreator =
    revision.createdBy?.type === "api_key" ? revision.createdBy : null;
  const systemCreator =
    revision.createdBy?.type === "system" ? revision.createdBy : null;
  const authorId =
    !apiKeyCreator && !systemCreator ? (draftAuthorId ?? undefined) : undefined;
  const keyCreatorId = apiKeyCreator ? eventUserIdentity(apiKeyCreator) : null;
  const contribIds = (revision.contributors ?? []).filter(
    (id) => id !== keyCreatorId && id !== systemCreator?.id,
  );
  const contributorIds =
    authorId && !contribIds.includes(authorId)
      ? [authorId, ...contribIds]
      : contribIds;
  const generatedByRow = apiKeyCreator ? (
    <Box mb="3">
      <Text size="md" weight="medium" color="text-high" as="div" mb="2">
        Created by
      </Text>
      <EventUser
        user={apiKeyCreator}
        display="avatar-name-email"
        size="sm"
        wrap
      />
    </Box>
  ) : systemCreator ? (
    <Box mb="3">
      <Metadata
        label="Generated by"
        value={
          <em>
            {systemCreator.subtype === "ramp-schedule"
              ? "ramp schedule"
              : "system"}
          </em>
        }
      />
    </Box>
  ) : null;

  // Read-only review: the selected version is not an active draft. Same
  // two-column layout as the draft flow, but the actions column offers the
  // status-appropriate primary action instead of the review/publish flow:
  // "Roll back" (live), "Revert to this revision" (previously published), or
  // "Reopen as draft" (discarded).
  if (!isActiveDraft && actionsOnly) return null;
  if (!isActiveDraft) {
    const revertTarget = isLive
      ? previousPublishedRevision
      : revision.status === "published"
        ? revision
        : null;
    const canManageDrafts = permissionsUtil.canEditFeatureDrafts(feature);
    // Revert authority alone offers the action — a revert-only role holds no
    // draft rights. Unbound like the server's staging check: opening the flow
    // only proposes a revert; per-environment narrowing happens in the modal
    // against the chosen target.
    const canRevertHere =
      canManageDrafts ||
      permissionsUtil.canRevertFeature(feature, NO_ENVIRONMENT_BINDING);
    const canRevert = canRevertHere && !!revertTarget;
    const isDiscarded = revision.status === "discarded";
    // The first published revision has nothing behind it to roll back to, so
    // the whole revert affordance is dropped rather than explained away.
    const nothingToRevertTo = !isDiscarded && !revertTarget;
    // Same page header as the draft path, but the summary line describes
    // the terminal state (merged/published, live, or discarded) instead of a
    // pending merge.
    const status = isLive ? "live" : revision.status;
    // The actions-widget header reflects the review lifecycle, not deployment
    // state — "Live"/"Locked" aren't lifecycle stages, so terminal revisions
    // all read as "Published" here. Discarded stays (it can be reopened for
    // review). The title badge above still shows the precise live/locked state.
    const headerStatus = isDiscarded ? "discarded" : ("published" as const);
    const headerStatusColor = revisionStatusColor(headerStatus);
    const headerStatusLabel = isDiscarded ? "Discarded" : "Published";
    const headerStatusIcon = isDiscarded ? (
      revisionStatusIcon("discarded")
    ) : (
      <PiGitMergeBold />
    );
    const headerTitle =
      revision.title?.trim() ||
      revision.comment?.trim() ||
      `Revision ${revision.version}`;
    const baseV = readonlyBaseRevision?.version;

    // Errors surface inside the confirm modal via ModalForm's error handling.
    const doReopen = async () => {
      await apiCall(`/feature/${feature.id}/${revision.version}/reopen`, {
        method: "POST",
      });
      await mutate();
    };

    const readonlyHeader = (
      <ReviewHeader
        title={headerTitle}
        badgeStatus={status}
        version={revision.version}
        liveVersion={feature.version}
        lifecycle={isDiscarded ? "discarded" : "merged"}
        baseVersion={baseV}
        mergedIntoVersion={baseV}
        publishedDate={revision.datePublished ?? undefined}
        discardedDate={isDiscarded ? revision.dateUpdated : undefined}
        otherDrafts={headerOtherDrafts}
        subTab={subTab}
        setSubTab={setSubTab}
        onCompareRevisions={onCompareRevisions}
      />
    );

    const readonlyActionsColumn = (
      <Box className="appbox" style={{ overflow: "hidden" }}>
        {/* Status header – lifecycle status (Published / Discarded), not the
            deployment state (Live / Locked). */}
        <Flex
          align="center"
          px="4"
          style={{
            background: `var(--${headerStatusColor}-a3)`,
            borderBottom: "1px solid var(--gray-a4)",
            minHeight: 40,
          }}
        >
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
        </Flex>

        <Box p="4">
          {/* People: same widgets as the draft flow. Useful on locked / live
              / discarded revisions for attribution and audit context. */}
          {generatedByRow}
          {contributorIds.length > 0 && (
            <Box mb="3">
              <Text size="md" weight="medium" color="text-high" as="div" mb="2">
                Contributors
              </Text>
              <Flex direction="column" gap="2">
                {contributorIds.map((id) => (
                  <PersonRow key={id} user={actorFor(id)} />
                ))}
              </Flex>
            </Box>
          )}

          {reviewers.length > 0 && (
            <Box mb="3">
              <Text size="md" weight="medium" color="text-high" as="div" mb="2">
                Reviewers
              </Text>
              <Flex direction="column" gap="2">
                {reviewers.map(({ id, status, timestamp, stale, user }) => {
                  const reviewer = user ?? actorFor(id);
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

          {!nothingToRevertTo && (
            <Box mt="5" mb="4">
              <HelperText status="info" size="sm">
                {isDiscarded ? (
                  <>
                    This revision was discarded. Reopen it as a draft to
                    continue editing, mark it ready for review, and publish.
                  </>
                ) : isLive ? (
                  <>
                    This revision is currently live. Rolling back reverts the
                    Feature Flag to a previously published revision.
                  </>
                ) : (
                  <>
                    This revision was published and is now locked. You can
                    revert the Feature Flag back to this revision.
                  </>
                )}
              </HelperText>
            </Box>
          )}

          {isDiscarded ? (
            <Button
              variant="outline"
              onClick={() => setConfirmReopen(true)}
              disabled={!canManageDrafts}
              className={publishStyles.action}
            >
              Reopen as draft
            </Button>
          ) : nothingToRevertTo ? null : (
            <Button
              color="red"
              variant="outline"
              onClick={() => setRevertOpen(true)}
              disabled={!canRevert}
              className={publishStyles.action}
            >
              {isLive ? "Roll back" : "Revert to this revision"}
            </Button>
          )}

          {isDiscarded && !canManageDrafts && (
            <PermissionBlocker mt="2">
              You don&apos;t have permission to edit drafts for this Feature
              Flag.
            </PermissionBlocker>
          )}
          {!isDiscarded && !nothingToRevertTo && !canRevertHere && (
            <PermissionBlocker mt="2">
              You don&apos;t have permission to revert this Feature Flag.
            </PermissionBlocker>
          )}
        </Box>
      </Box>
    );

    return pageWrapper(
      <>
        {revertOpen && revertTarget && (
          <RevertModal
            feature={feature}
            revision={revertTarget}
            revisionList={revisionList}
            rampSchedules={rampSchedules ?? []}
            close={() => setRevertOpen(false)}
            mutate={mutate}
            setVersion={setVersion}
          />
        )}
        {confirmReopen && (
          <ModalStandard
            trackingEventModalType="reopen-feature-revision"
            open={true}
            header="Reopen Revision"
            cta="Reopen"
            close={() => setConfirmReopen(false)}
            submit={doReopen}
          >
            This will reopen the revision and allow you to make further changes
            or mark it ready for review again.
          </ModalStandard>
        )}
        {readonlyHeader}
        {columns(
          renderLeftColumn(readonlyDiffs, {
            before: readonlyBeforeInput,
            after: readonlyAfterInput,
          }),
          readonlyActionsColumn,
        )}
      </>,
    );
  }

  // Active draft, but the merge baseline hasn't loaded yet (rare).
  if (!mergeResult) {
    return pageWrapper(<Callout status="info">Loading draft changes…</Callout>);
  }

  const allDiffs = [...resultDiffs, ...rampDiffs];
  const hasChanges = mergeResultHasChanges(mergeResult) || rampDiffs.length > 0;

  const isStranded = isStrandedLiveRevision({
    featureVersion: feature.version,
    revisionVersion: revision.version,
    revisionStatus: revision.status,
    hasChanges,
  });

  const linkedRamps = (rampSchedules ?? []).filter(
    (r) =>
      r.status === "pending" &&
      r.targets.some(
        (t) =>
          t.entityId === feature.id &&
          t.activatingRevisionVersion === revision.version,
      ),
  );

  // Publish authority, or the narrow atom that could land this exact change in
  // one step: a pure revert under revert authority, a pure archive under delete
  // authority. Staging a change as a draft must not require an atom that landing
  // it directly doesn't. Provenance is all the client can see — the server
  // re-verifies purity.
  // Separate so the blocker can name it: the fix differs (drop a Targeting
  // Project, or find someone who may target it).
  const stagedTargeting = withStagedTargeting(
    feature,
    mergeResult?.success ? mergeResult.result.metadata : undefined,
  );
  const stagedTargetingRefusal = targetingRefusal({
    permissions: permissionsUtil,
    optedOut: targetingOptOut,
    existing: feature,
    proposed: stagedTargeting,
  });
  const holdsStagedTargeting = stagedTargetingRefusal === null;
  const stagedTargetingOptedOut = stagedTargetingRefusal?.cause === "opted-out";
  const hasPublishPermission =
    (permissionsUtil.canPublishFeature(feature, affectedRevisionEnvs) ||
      (draftStagesRevert &&
        permissionsUtil.canRevertFeature(feature, affectedRevisionEnvs)) ||
      (draftStagesArchive &&
        permissionsUtil.canDeleteFeature(feature, affectedRevisionEnvs))) &&
    // A draft that also relocates the flag lands in the destination, so the
    // narrow atoms above don't carry it — same rule the publish endpoint applies.
    holdsFeatureMoveDestination(
      permissionsUtil,
      feature,
      mergeResult?.success ? mergeResult.result.metadata?.project : undefined,
      affectedRevisionEnvs,
    ) &&
    // Landing widens delivery to whatever the draft targets, same as the endpoint.
    holdsStagedTargeting;

  // Publishing is currently blocked (merge conflict, required rebase/divergence,
  // ramp lockdown, or nothing to publish). Used to suppress the reviewer's
  // one-step "Approve and publish" options — approving still works, but the
  // publish half can't proceed, so we shouldn't offer it.
  const reviewerPublishBlocked =
    !mergeResult.success ||
    !hasChanges ||
    !(governance ? governance.canPublish : true) ||
    featureLockedByRamp ||
    featureLockedBySchedule;

  // Determine whether approvals are required by diffing the merged result
  // against live (mirrors the feature overview's gating calculation).
  let requireReviews = false;
  if (baseRevision) {
    const filledBaseRevision = {
      ...baseRevision,
      ...fillRevisionFromFeature(baseRevision, feature),
    };
    const filledRevision = {
      ...revision,
      ...fillRevisionFromFeature(revision, feature),
    };
    let effectiveRevision: typeof filledRevision = filledRevision;
    let effectiveBase: typeof filledBaseRevision = filledBaseRevision;
    if (mergeResult.success && liveRevision) {
      const filledLive = {
        ...liveRevision,
        ...liveRevisionFromFeature(liveRevision, feature),
      };
      effectiveRevision = {
        ...filledLive,
        ...mergeResult.result,
        rules: mergeResult.result.rules ?? filledLive.rules,
        rampActions: revision.rampActions,
      };
      effectiveBase = filledLive;
    }
    const liveRampScheduleEnvs = new Map<string, string[] | "all">();
    for (const action of effectiveRevision.rampActions ?? []) {
      if (action.mode !== "update") continue;
      const liveSchedule = rampSchedules?.find(
        (schedule) => schedule.id === action.rampScheduleId,
      );
      if (liveSchedule) {
        liveRampScheduleEnvs.set(
          action.rampScheduleId,
          getEnvsFromRampSchedule(liveSchedule),
        );
      }
    }
    requireReviews = checkIfRevisionNeedsReview({
      feature,
      baseRevision: effectiveBase,
      revision: effectiveRevision,
      orgEnvironments: environments,
      settings,
      requireApprovalsLicensed: hasCommercialFeature("require-approvals"),
      liveRampScheduleEnvs,
    });
  }

  // With no review needed, "when approved" waits on an optional review, so a
  // date is the plainer default.
  const effectivePublishMode: "approve" | "date" = offerWhenApproved
    ? canArmOnDate || scheduledPending
      ? (publishMode ?? (requireReviews ? "approve" : "date"))
      : "approve"
    : armedWhenApproved
      ? "approve"
      : "date";

  const state = getReviewAndPublishState({
    // Feature edits demote a changes-requested revision back to `draft`, and the
    // request-review endpoint only accepts `draft`.
    editsResetStatus: true,
    requireReviews,
    status: revision.status,
    mergeSuccess: mergeResult.success,
    hasChanges: hasChanges || isStranded,
    // Recall is derived from this in the state machine, and revert/delete
    // authority may recall a review request on a draft they authored — so pass
    // the widened predicate rather than the bare draft atom.
    canManageDraft: canAdvanceDraft,
    isReviewRequester,
    isContributor: !!userId && contributorIds.includes(userId),
    // `authoredFeatureDraft` — author OR contributor, matching this engine.
    isDraftOwner: authoredDraft,
    isReviewer: !!userId && reviewers.some((r) => r.id === userId),
    adminPublish,
    hasSelectedExperiments: selectedExperiments.size > 0,
    onlyScheduledSelected,
    scheduledStartDay,
    experimentsStep,
    featureLockedByRamp,
    featureLockedBySchedule,
    checklistIncomplete,
    // Publish waits on loading checklists, though they show no blocker yet.
    checklistBlocked: checklistBlocked || checklistLoading,
    checklistAcknowledged: skipsChecklist,
    governanceCanPublish: governance ? governance.canPublish : true,
  });
  const canRecallReview = serverRights
    ? serverRights.canRecall && isInReviewCycle(revision.status)
    : state.canRecallReview;

  const doSubmit = async () => {
    setSubmitError(null);
    try {
      switch (state.submitAction) {
        case "next-experiments":
          toggleChecklistStep(true);
          return;
        case "request-review": {
          setSubmitting(true);
          const dateArmed =
            autoPublishArmed &&
            effectivePublishMode === "date" &&
            !!scheduleDate;
          await apiCall(`/feature/${feature.id}/${revision.version}/request`, {
            method: "POST",
            body: JSON.stringify({
              mergeResultSerialized: JSON.stringify(mergeResult),
              comment,
              autoPublishOnApproval:
                autoPublishArmed &&
                canArmWhenApproved &&
                effectivePublishMode === "approve",
              scheduledPublishAt: dateArmed ? scheduleDate : null,
              scheduledPublishLockEdits: scheduleLockEdits,
              scheduledPublishLockOthers: scheduleLockOthers,
            }),
          });
          // The review log drives reviewRequesterId (and thus the "Retract
          // review request" affordance) — refresh it alongside the revision.
          await Promise.all([mutate(), mutateReviewLog()]);
          return;
        }
        case "publish":
          setSubmitting(true);
          await apiCall(`/feature/${feature.id}/${revision.version}/publish`, {
            method: "POST",
            body: JSON.stringify({
              mergeResultSerialized: JSON.stringify(mergeResult),
              comment,
              adminOverride: adminPublish,
              skipChecklist: skipsChecklist || adminPublish,
            }),
          });
          await mutate();
          onPublish && onPublish();
          return;
        case "none":
        default:
          return;
      }
    } catch (e) {
      await mutate();
      failSubmit(e, "Something went wrong");
    } finally {
      setSubmitting(false);
    }
  };
  doSubmitRef.current = doSubmit;

  const experimentNames = listFormat.format(
    unstartedExperiments.map((e) => e.name),
  );
  // The server refuses an armed publish that would leave these unstarted.
  const armedLaunchWarning =
    armedWhenApproved && launchesExperiments ? (
      <HelperText status="warning" size="sm" mt="2">
        This draft isn&apos;t set to start {experimentNames}, so it won&apos;t
        publish on its own. Set it to start them, or publish it directly once
        it&apos;s approved.
      </HelperText>
    ) : null;

  // Nobody is there to finish the checklist when an armed publish runs.
  const armedChecklistWarning =
    (autoPublishArmed || revisionAutoPublishArmed) &&
    selectedExperiments.size > 0 &&
    !checklistLoading &&
    (checklistBlocked || (checklistIncomplete && !skipsChecklist)) ? (
      <HelperText status="warning" size="sm" mt="2" mb="3">
        This draft publishes without starting any experiment that still has To
        Do items left
      </HelperText>
    ) : null;

  // The approval answers 200 even when the server refuses the armed publish, so
  // ask what landed.
  const confirmArmedPublish = async () => {
    // On a failed read, the refreshed page still shows the revision's status.
    const status = await apiCall<{ revisions: FeatureRevisionInterface[] }>(
      `/feature/${feature.id}/revisions?versions=${revision.version}`,
    ).then(
      (res) => res.revisions?.[0]?.status ?? null,
      () => null,
    );
    if (status === "published") {
      onPublish?.();
    } else if (status === "approved") {
      setArmedPublishMissed(
        launchesExperiments
          ? `This draft isn't set to start ${experimentNames}, so it didn't publish on its own. Publish it directly instead.`
          : "The automatic publish didn't run.",
      );
    }
  };

  // Persist the "publish when approved" arming. On the full page, a draft's
  // goes with its own submit.
  const doToggleAutoPublish = async (enabled: boolean) => {
    setAutoPublishArmed(enabled);
    if (actionsOnly || revision.status !== "draft") {
      try {
        await apiCall(
          `/feature/${feature.id}/${revision.version}/toggle-auto-publish`,
          {
            method: "POST",
            body: JSON.stringify({ enabled }),
          },
        );
        await mutate();
      } catch (e) {
        setAutoPublishArmed(!enabled);
        setScheduleError(e.message || "Could not change auto-publish");
      }
    }
  };

  const persistSchedule = async (
    date: string,
    lockEdits: boolean,
    lockOthers: boolean,
    bypassApproval = false,
  ): Promise<boolean> => {
    if (!date || !revision) return false;
    setScheduleError(null);
    setSavingSchedule(true);
    try {
      if (checklistIncomplete && checklistAcknowledged) {
        await saveSkipChecklist(true);
      }
      await apiCall(
        `/feature/${feature.id}/${revision.version}/schedule-publish`,
        {
          method: "POST",
          body: JSON.stringify({
            scheduledPublishAt: date,
            lockEdits,
            lockOthers,
            bypassApproval,
          }),
        },
      );
      await mutate();
      return true;
    } catch (e) {
      setScheduleError(e.message || "Could not schedule publish");
      return false;
    } finally {
      setSavingSchedule(false);
    }
  };

  // On the full page, a review-required draft arms its schedule on "Submit for
  // review". Otherwise (or with the admin bypass) the Schedule button saves it.
  const scheduleSavesOnItsOwn =
    revision?.status !== "draft" || !requireReviews || scheduleBypassApproval;

  // The admin bypass toggle is only meaningful when this revision would
  // otherwise need approval to publish (review required and not yet approved).
  const canBypassScheduleApproval =
    canAdminPublish && requireReviews && revision?.status !== "approved";

  // The date, locks and bypass are only the form's until this saves them.
  const scheduling =
    autoPublishArmed &&
    effectivePublishMode === "date" &&
    (actionsOnly || scheduleSavesOnItsOwn) &&
    showAutoPublishEditable;
  const doSchedule = async () => {
    const ok = await persistSchedule(
      scheduleDate,
      scheduleLockEdits,
      scheduleLockOthers,
      scheduleBypassApproval,
    );
    if (ok) setEditingSchedule(false);
  };

  const doClearSchedule = async () => {
    if (!revision) return;
    setScheduleError(null);
    setSavingSchedule(true);
    try {
      await apiCall(
        `/feature/${feature.id}/${revision.version}/schedule-publish`,
        {
          method: "POST",
          body: JSON.stringify({ scheduledPublishAt: null }),
        },
      );
      await mutate();
      setScheduleDate("");
    } catch (e) {
      setScheduleError(e.message || "Could not cancel schedule");
    } finally {
      setSavingSchedule(false);
    }
  };

  // Arming uses the mode currently chosen in the dropdown.
  const doSetAutoPublishArmed = async (armed: boolean) => {
    setScheduleError(null);
    if (!armed) {
      setAutoPublishArmed(false);
      setEditingSchedule(false);
      if (scheduledPending) {
        await doClearSchedule();
      } else if (revisionAutoPublishArmed) {
        await doToggleAutoPublish(false);
      }
      return;
    }
    // Keep the editable controls open while configuring a freshly armed schedule.
    setEditingSchedule(true);
    if (effectivePublishMode === "approve") {
      await doToggleAutoPublish(true);
    } else {
      setPublishMode("date");
      setAutoPublishArmed(true);
    }
  };

  // Switch arming modes. When not yet armed this only records the preference.
  const doSetPublishMode = async (mode: "approve" | "date") => {
    setScheduleError(null);
    setPublishMode(mode);
    if (!autoPublishArmed) return;
    if (mode === "approve") {
      if (scheduledPending) await doClearSchedule();
      await doToggleAutoPublish(true);
    }
  };

  const doRecallReview = async () => {
    setSecondaryError(null);
    setSecondaryLoading("recall");
    try {
      await apiCall(
        `/feature/${feature.id}/${revision.version}/recall-review`,
        { method: "POST" },
      );
      // Refresh the log too — the Reviewers widget and timeline derive
      // verdict state from the log SWR key, not the revision data.
      await Promise.all([mutate(), mutateReviewLog()]);
    } catch (e) {
      setSecondaryError(e.message || "Something went wrong");
    } finally {
      setSecondaryLoading(null);
    }
  };

  const doUndoReview = async () => {
    setSecondaryError(null);
    setSecondaryLoading("undo");
    try {
      await apiCall(`/feature/${feature.id}/${revision.version}/undo-review`, {
        method: "POST",
      });
      await Promise.all([mutate(), mutateReviewLog()]);
    } catch (e) {
      setSecondaryError(e.message || "Something went wrong");
    } finally {
      setSecondaryLoading(null);
    }
  };

  // A start publishes one draft per Feature Flag, the one queued on the experiment.
  const startsThisDraft = experiments.filter((exp) =>
    exp.pendingFeatureDrafts?.some(
      (d) =>
        d.featureId === feature.id && d.revisionVersion === revision.version,
    ),
  );
  const startsOtherDraft = experiments.filter(
    (exp) => !startsThisDraft.includes(exp),
  );
  const experimentLinks = (group: ExperimentInterfaceStringDates[]) =>
    listFormat.formatToParts(group.map((exp) => exp.id)).map((part, i) => {
      const exp = group.find((e) => e.id === part.value);
      return part.type === "element" && exp ? (
        <Link key={exp.id} href={`/experiment/${exp.id}`}>
          {exp.name}
        </Link>
      ) : (
        <Fragment key={i}>{part.value}</Fragment>
      );
    });

  const renderExperimentGroup = (
    title: string,
    group: ExperimentInterfaceStringDates[],
  ) => (
    <>
      <Flex align="center" gap="1" mb="2">
        <PiFlaskBold />
        <Text>{title}</Text>
      </Flex>
      {group.map((experiment) => (
        <Box key={experiment.id}>
          <Checkbox
            value={selectedExperiments.has(experiment.id)}
            setValue={(e) => setExperimentStart(experiment.id, e === true)}
            disabled={!canSetExperimentStarts}
            label={experiment.name}
            weight="regular"
          />
        </Box>
      ))}
    </>
  );

  const renderExperimentSelection = () =>
    experiments.length > 0 ? (
      <Box mb="3">
        {immediateStartExperiments.length > 0 && (
          <Box mb={scheduledExperiments.length > 0 ? "3" : "0"}>
            {renderExperimentGroup(
              "Start running experiments upon publishing:",
              immediateStartExperiments,
            )}
          </Box>
        )}
        {scheduledExperiments.length > 0 && (
          <Box>
            {renderExperimentGroup(
              "Approve scheduled start for experiments:",
              scheduledExperiments,
            )}
          </Box>
        )}
        {startSaveError && (
          <HelperText status="error" size="sm" mt="2">
            {startSaveError}
          </HelperText>
        )}
      </Box>
    ) : null;

  // ── Focused sub-flow modals (launched from the page) ──
  const conflictModal =
    resolveConflicts && !mergeResult.success ? (
      <ModalPaged
        open={true}
        trackingEventModalType="resolve-conflicts"
        header="Resolve Conflicts"
        submit={async () => {
          try {
            await apiCall(`/feature/${feature.id}/${revision.version}/rebase`, {
              method: "POST",
              body: JSON.stringify({
                // The server recomputes autoMerge with these strategies and
                // byte-compares — so send the strategies-applied result.
                mergeResultSerialized: JSON.stringify(resolvedMergeResult),
                strategies,
              }),
            });
          } catch (e) {
            await mutate();
            throw e;
          }
          await mutate();
          // Don't let stale picks silently auto-resolve a future conflict
          // on the same key.
          setStrategies({});
        }}
        cta="Update Draft"
        close={() => setResolveConflicts(false)}
        size="max"
        pages={[
          {
            id: "fix-conflicts",
            label: "Fix Conflicts",
            blocked: resolvedMergeResult?.success
              ? false
              : "Resolve all conflicts first",
            content: (
              <>
                <Box
                  mb="4"
                  style={{ maxWidth: 800, margin: "0 auto var(--space-4)" }}
                >
                  <Callout status="info" icon={<PiGitMergeBold size={18} />}>
                    Your draft is based on an older version, and the live
                    version has since been published with conflicting changes.
                    Resolve each conflict below, then click{" "}
                    <Text as="span" weight="medium">
                      Update Draft
                    </Text>{" "}
                    to rebase your draft onto the current live version.
                  </Callout>
                </Box>
                {mergeResult.conflicts.map((conflict) => (
                  <ExpandableConflict
                    conflict={conflict}
                    key={conflict.name}
                    strategy={strategies[conflict.key] || ""}
                    setStrategy={(strategy) => {
                      setStrategies({
                        ...strategies,
                        [conflict.key]: strategy,
                      });
                    }}
                    liveRevision={liveRevision}
                    draftRevision={revision}
                  />
                ))}
              </>
            ),
          },
          {
            id: "review-changes",
            label: "Review Changes",
            content: hasChanges ? (
              <Flex direction="column" gap="4">
                {resolvedResultDiffs
                  .filter((d) => d.a !== d.b)
                  .map((diff) => (
                    <ExpandableDiff
                      key={diff.title}
                      {...diff}
                      defaultOpen
                      styles={COMPACT_DIFF_STYLES}
                      leftTitle={
                        <RevisionLabel
                          version={liveRevision?.version ?? 0}
                          title={liveRevision?.title}
                          minWidth={0}
                        />
                      }
                      rightTitle={
                        <RevisionLabel
                          version={revision.version}
                          title={revision.title}
                          minWidth={0}
                        />
                      }
                    />
                  ))}
              </Flex>
            ) : (
              <Text as="p" color="text-low">
                Your draft and the live version are identical.
              </Text>
            ),
          },
        ]}
      />
    ) : null;

  const canDoPrimary =
    state.submitAction === "publish"
      ? hasPublishPermission &&
        (adminPublish ||
          !requireReviews ||
          (approvalsCoverFootprint &&
            requiredTeams.satisfied &&
            requiredProjects.satisfied))
      : true;

  // Shared by the no-changes empty state and the actions column kebab — the
  // only two places an active draft can be discarded from.
  //
  // Narrower than advancing, matching `canDiscardFeatureDraft`: draft authority or
  // authorship. A narrow atom may land this draft or leave it, but not throw away
  // work that isn't its own — the same rule the generic tab applies.
  const canDiscardDraft =
    !!revision &&
    (serverRights?.canDiscard ??
      canDiscardFeatureDraftControl({
        permissions: permissionsUtil,
        feature,
        draft: revision,
        userId,
      }));
  const discardConfirmModal = confirmDiscard ? (
    <DiscardDraftModal
      trackingEventModalType="discard-feature-revision"
      close={() => setConfirmDiscard(false)}
      discard={async () => {
        try {
          await apiCall(`/feature/${feature.id}/${revision.version}/discard`, {
            method: "POST",
          });
          setVersion(feature.version);
        } finally {
          await mutate();
        }
      }}
    />
  ) : null;

  // Only while the draft still sits approved.
  const armedPublishNotice =
    revision.status === "approved" ? armedPublishMissed : null;

  // Hoisted out of the footer render so the read-only schedule card (shown to
  // reviewers/non-managers) can tell whether the arming control will already
  // render it below the rebase/divergence notice — and avoid showing it twice.
  // Step actions precede publish (Request Review / Submit Review / Next). In
  // the review, the bar above submits for review.
  const isStepAction =
    !actionsOnly &&
    state.hasSubmit &&
    state.submitAction !== "publish" &&
    state.submitAction !== "none" &&
    state.submitAction !== "next-experiments";
  const continueToPublish =
    state.submitAction === "next-experiments" && !experimentsStep;

  // What's blocking publish (ignoring adminPublish so it stays visible while the
  // checkbox is unchecked). `overridable` gates the admin-bypass checkbox.
  type BlockInfo = { overridable: boolean } | null;
  const blockInfo: BlockInfo = (() => {
    if (!mergeResult.success) return { overridable: false };
    if (!hasChanges && !isStranded) return { overridable: false };
    if (!hasPublishPermission) return { overridable: false };
    if (
      requireReviews &&
      !adminPublish &&
      ["draft", "pending-review", "changes-requested"].includes(revision.status)
    )
      return { overridable: true };
    // Overridable so the bypass affordance stays reachable — the state that
    // most needs it.
    if (requireReviews && !adminPublish && !approvalsCoverFootprint)
      return { overridable: true };
    // Properly approved, but the rule's required team has not signed off.
    if (requireReviews && !adminPublish && !requiredTeams.satisfied)
      return { overridable: true };
    // Or a targeting project's own reviewers have not.
    if (requireReviews && !adminPublish && !requiredProjects.satisfied)
      return { overridable: true };
    if (!adminPublish && !governance?.canPublish) return { overridable: true };
    if (!adminPublish && featureLockedByRamp) return { overridable: true };
    if (!adminPublish && featureLockedBySchedule) return { overridable: true };
    return null;
  })();

  // Publish section (divider, admin-bypass, Publish button) is hidden for
  // not-yet-approved drafts unless an admin can bypass.
  const adminCanBypassNow =
    canAdminPublish &&
    mergeResult.success &&
    (blockInfo?.overridable || adminPublish);
  // Also shown when a would-be bypasser lacks publish authority (a staged
  // targeting or move destination), so the blocker can say why.
  const showPublishSection =
    state.submitAction === "publish" ||
    continueToPublish ||
    adminCanBypassNow ||
    (canAdminPublish && mergeResult.success && !hasPublishPermission);

  // Renders in every phase, so it must claim no status: an uncovered approval
  // can still stand after a later "changes requested" verdict.
  const coverageBlockMessage = hasUncoveredApproval
    ? uncoveredFootprintEnvs.length
      ? `None of this draft's approvals cover ${uncoveredFootprintEnvs.join(", ")}. Someone with review access there must approve it.`
      : `None of this draft's approvals cover everything it changes.`
    : null;
  const approvalGateUnmet =
    requireReviews &&
    (!requiredTeams.satisfied ||
      !requiredProjects.satisfied ||
      hasUncoveredApproval);
  // "Continue to Publish" is the same publish path with a checklist step in
  // front, so selecting an experiment must not change which bands show.
  const onPublishPath =
    state.submitAction === "publish" ||
    state.submitAction === "next-experiments";
  // An approved draft warrants the band only while a gate is unmet — otherwise
  // the publish section already carries the state, and "Publishing is blocked"
  // would contradict an enabled CTA.
  const showApprovalBand =
    requireReviews &&
    !!revision &&
    !onPublishPath &&
    (revision.status === "approved"
      ? approvalGateUnmet
      : revision.status === "draft" || isInReviewCycle(revision.status));
  // As a to-do list, the list ends in Publish even before anything allows it.
  const showPublishToCome =
    !!reviewTodo && isActiveDraft && !showPublishSection && !isStepAction;
  // The arming control (and thus a dated schedule card) renders in the step
  // block, the publish section or beside the Publish to come. When none shows,
  // the read-only card falls back to the summary block above.
  const armingRendersBelow =
    isStepAction || showPublishSection || showPublishToCome;
  // The poller gave up on this draft's scheduled publish (cleared on cancel or
  // re-arm): shown with the controls that would retry it, or alone without them.
  const publishFailure =
    isActiveDraft && revision?.scheduledPublishGaveUpAt ? (
      <ScheduledPublishFailure
        error={revision.scheduledPublishLastError}
        mb="3"
      />
    ) : null;
  // In actionsOnly the host draws the section heading and divider, so the
  // publish section only needs its own divider below the approval band.
  const publishDivider = (!actionsOnly || showApprovalBand) && !reviewTodo;
  // The publish section's own post-approval gate (see below).
  const publishGated =
    requireReviews &&
    !adminPublish &&
    onPublishPath &&
    (!requiredTeams.satisfied ||
      !requiredProjects.satisfied ||
      hasUncoveredApproval);
  // As a to-do list, an approval that clears every gate is a done row.
  const showApprovedTodo =
    !!reviewTodo &&
    requireReviews &&
    revision?.status === "approved" &&
    !showApprovalBand &&
    !publishGated;

  // Hard merge conflicts no longer short-circuit the page: keep the
  // two-column layout so reviewers can still see draft-vs-live changes
  // alongside a "Fix conflicts" CTA in the actions column.

  // ── Full-width page header: big title, status badge, and a
  // one-line summary of which revision merges into which. We surface the
  // review requester once a review has actually been requested; otherwise we
  // just describe what would be merged. ──
  // Match the status colors/labels used by the revision selector badge.
  const reviewRequested =
    requireReviews &&
    (revision.status === "pending-review" ||
      revision.status === "approved" ||
      revision.status === "changes-requested");
  // Attribute the request to whoever actually clicked "Submit for review" (from
  // the review log — the same source that feeds the "Revert to draft" gate).
  // The revision author is only a fallback while the log loads, since the
  // requester is often a different person than the author.
  const requesterId = reviewRequesterId || draftAuthorId || undefined;
  const requesterName = requesterId
    ? eventUserLabel(
        reviewRequest && reviewRequest.id === requesterId
          ? reviewRequest.user
          : actorFor(requesterId),
        { nameFor },
      )
    : "";
  const headerTitle =
    revision.title?.trim() ||
    revision.comment?.trim() ||
    `Revision ${revision.version}`;

  const mergeHeader = (
    <ReviewHeader
      title={headerTitle}
      badgeStatus={revision.status}
      version={revision.version}
      liveVersion={feature.version}
      baseVersion={revision.baseVersion}
      reviewRequesterName={
        reviewRequested && requesterName ? requesterName : undefined
      }
      lifecycle="active"
      otherDrafts={headerOtherDrafts}
      subTab={subTab}
      setSubTab={setSubTab}
      onCompareRevisions={onCompareRevisions}
      hideSubTabs={experimentsStep}
    />
  );

  // ── Left column: all of the changes, then history ──
  const launching = experiments.filter((e) => selectedExperiments.has(e.id));
  const launchNoun = launching.every((e) => e.type === "multi-armed-bandit")
    ? launching.length === 1
      ? "this bandit"
      : "these bandits"
    : launching.length === 1
      ? "this experiment"
      : "these experiments";
  const changesColumn = experimentsStep ? (
    <Box mb={actionsOnly ? "4" : undefined} data-publish-check="caution">
      {/* In the publish card, its own title already says what this is. */}
      {!actionsOnly && (
        <Heading as="h3" size="md" mb="1">
          Review &amp; {onlyScheduledSelected ? "Schedule" : "Publish"}
        </Heading>
      )}
      <Flex align="center" gap="3" mb="2">
        <Flex
          align="center"
          justify="center"
          flexShrink="0"
          style={{
            width: 28,
            height: 28,
            borderRadius: "50%",
            background: "var(--violet-a3)",
            color: "var(--violet-11)",
            fontSize: 18,
          }}
        >
          <PiFlaskBold />
        </Flex>
        <Text size="md" weight="semibold" color="text-high">
          Publishing this draft {onlyScheduledSelected ? "schedules" : "starts"}{" "}
          {launchNoun}
          {onlyScheduledSelected
            ? " to start"
            : selectedScheduledCount > 0
              ? " at the times below"
              : ""}
        </Text>
      </Flex>
      <Flex direction="column" gap="4">
        {launching.map((experiment) => {
          const scheduledStartDate = getFutureScheduledStartDate(experiment);
          return (
            // The line above's detail, in line with its text.
            <Box
              key={experiment.id}
              p="3"
              style={{
                marginLeft: 40,
                background: "var(--gray-a2)",
                border: "1px solid var(--gray-a4)",
                borderRadius: "var(--radius-3)",
              }}
            >
              <PreLaunchChecklistForDraftFeature
                experiment={experiment}
                feature={feature}
                mutateExperiment={mutate}
                onReady={(status) =>
                  handleChecklistReady(experiment.id, status)
                }
                // Only a scheduled start says more than the line above.
                details={
                  scheduledStartDate ? (
                    <SummaryGrid>
                      <SummaryRow label="Start">
                        {scheduledTime(scheduledStartDate)}
                      </SummaryRow>
                    </SummaryGrid>
                  ) : null
                }
              />
              <QaOverridesStartNote experiment={experiment} mt="3" />
            </Box>
          );
        })}
      </Flex>
    </Box>
  ) : (
    // Left column shared with the read-only review (see renderLeftColumn).
    // The right actions column is rendered separately.
    renderLeftColumn(
      allDiffs,
      { before: currentRevisionData, after: draftRawAfter },
      state.canUndoReview,
    )
  );

  // ── Right column: reviewer / approval-flow actions and state ──
  const statusColor = revisionStatusColor(revision.status);
  const actionsColumn = (
    <Box
      className={actionsOnly ? undefined : "appbox"}
      style={actionsOnly ? undefined : { overflow: "hidden" }}
    >
      {/* Status header – colored tint matching the revision badge */}
      {!actionsOnly && (
        <Flex
          align="center"
          px="4"
          style={{
            background: `var(--${statusColor}-a3)`,
            borderBottom: "1px solid var(--gray-a4)",
            minHeight: 40,
          }}
        >
          <Flex
            align="center"
            gap="2"
            style={{ color: `var(--${statusColor}-11)` }}
          >
            {revisionStatusIcon(revision.status) && (
              <Box style={{ fontSize: 18, lineHeight: 1, display: "flex" }}>
                {revisionStatusIcon(revision.status)}
              </Box>
            )}
            <Heading as="h4" size="sm">
              <span style={{ color: `var(--${statusColor}-11)` }}>
                {revisionStatusLabel(revision.status)}
              </span>
            </Heading>
          </Flex>

          {(canRecallReview || state.canUndoReview || canDiscardDraft) && (
            <Box ml="auto" style={{ marginRight: -6 }}>
              <DropdownMenu
                trigger={
                  <IconButton
                    variant="ghost"
                    color="gray"
                    radius="full"
                    size="2"
                    highContrast
                    style={{ margin: 0 }}
                    aria-label="Draft actions"
                  >
                    <BsThreeDotsVertical size={16} />
                  </IconButton>
                }
                open={actionsDropdownOpen}
                onOpenChange={setActionsDropdownOpen}
                menuPlacement="end"
                variant="soft"
              >
                <DropdownMenuGroup>
                  {canRecallReview && (
                    <DropdownMenuItem
                      disabled={secondaryLoading !== null}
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
                      disabled={secondaryLoading !== null}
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
                      disabled={secondaryLoading !== null}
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
        </Flex>
      )}

      <Box p={actionsOnly ? "0" : "4"}>
        {/* ── People: contributors first, reviewers (when required) just
            beneath. Both render compactly — avatar + name on top, email
            below — so long emails wrap naturally instead of overflowing
            the narrow actions column. ── */}
        {!actionsOnly && generatedByRow}
        {!actionsOnly && contributorIds.length > 0 && (
          <Box mb="3">
            <Text size="md" weight="medium" color="text-high" as="div" mb="2">
              Contributors
            </Text>
            <Flex direction="column" gap="2">
              {contributorIds.map((id) => (
                <PersonRow key={id} user={actorFor(id)} />
              ))}
            </Flex>
          </Box>
        )}

        {!actionsOnly &&
          requireReviews &&
          (reviewers.length > 0 || revision.status === "pending-review") && (
            <Box mb="3">
              <Text size="md" weight="medium" color="text-high" as="div" mb="2">
                Reviewers
              </Text>
              {reviewers.length === 0 &&
                revision.status === "pending-review" && (
                  <Text size="sm" color="text-mid" as="div">
                    No reviews yet.
                  </Text>
                )}
              <Flex direction="column" gap="2">
                {reviewers.map(({ id, status, timestamp, stale, user }) => {
                  const reviewer = user ?? actorFor(id);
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

        {/* Right under the Reviewers status. The waiting phase is suppressed
            when the admin-bypass publish section renders below — "waiting for
            a reviewer" next to a working Publish button reads as a
            contradiction. */}
        {showApprovedTodo && (
          <ApprovalStatusBand
            phase="approved"
            unmet={[]}
            todo={reviewTodo}
            teamRules={requiredTeams.rules}
            projectRules={requiredProjects.all}
          />
        )}
        {reviewTodo && !requireReviews && !blockInfo && <NoReviewStatus />}
        {showApprovalBand && (
          <Box mt={reviewTodo ? "0" : "4"}>
            <ApprovalStatusBand
              todo={reviewTodo}
              teamRules={requiredTeams.rules}
              projectRules={requiredProjects.all}
              phase={
                revision.status === "approved"
                  ? "gated"
                  : state.waitingForReview && !canReview && !showPublishSection
                    ? "waiting"
                    : "draft"
              }
              footprint={reviewFootprint}
              unmet={requiredTeams.unmet}
              unmetProjects={requiredProjects.unmet}
              coverageMessage={coverageBlockMessage}
              showSelfApprovalNote={!!isBlockedContributor && canReview}
              canRecallReview={canRecallReview}
              recallDisabled={secondaryLoading !== null}
              onRecallReview={doRecallReview}
            />
          </Box>
        )}

        {(actionsOnly || !experimentsStep) &&
          isActiveDraft &&
          renderExperimentSelection()}

        {/* Mirrors every child's render condition — an empty box still draws
            its margin. */}
        {((isActiveDraft && !!revision?.scheduledPublishGaveUpAt) ||
          (showAutoPublishReadonly &&
            !!revision &&
            (!scheduledPending || !armingRendersBelow)) ||
          (canReview && !adminPublish && !actionsOnly) ||
          (!showPublishSection &&
            !!revision &&
            !!governance &&
            (governance.divergence !== "current" ||
              governance.staleApproval)) ||
          isStepAction ||
          showPublishSection ||
          !!reviewTodo ||
          !!submitError ||
          !!secondaryError ||
          !!armedPublishNotice) && (
          <Box mt={showApprovalBand || actionsOnly ? "0" : "6"}>
            {!armingRendersBelow && publishFailure}

            {/* Read-only arming summary for reviewers / non-managers. The dated
              schedule card renders with the arming control below the rebase
              notice when a publish/step section exists; here it's only a
              fallback for when neither section is shown (e.g. pending review). */}
            {showAutoPublishReadonly &&
              revision &&
              (scheduledPending ? (
                !armingRendersBelow &&
                renderScheduleCard(
                  scheduleArmedByAdmin
                    ? {
                        onCancel: canCancelAdminSchedule
                          ? () => doSetAutoPublishArmed(false)
                          : undefined,
                        note: "Armed by an admin (approval bypassed). Cancel and re-arm to change it.",
                      }
                    : {},
                )
              ) : (
                // "When approved" is just a toggle — show a disabled checkbox.
                <>
                  <Checkbox
                    label="Automatically publish when approved"
                    weight="regular"
                    disabled
                    value={true}
                    setValue={() => {}}
                  />
                  {armedLaunchWarning}
                  {armedChecklistWarning}
                </>
              ))}

            {/* Submit review — reviewer action, opens the comment/decision popover */}
            {canReview && !adminPublish && !actionsOnly && !experimentsStep && (
              <Flex direction="column" gap="3">
                <ReviewCommentPopover
                  submitUrl={`/feature/${feature.id}/${revision.version}/submit-review`}
                  storageKey={`review-comment:${feature.id}:${revision.version}`}
                  allowPublishOnApprove={autopublishOnApproval}
                  autoPublishArmed={revisionAutoPublishArmed}
                  autoPublishScheduled={scheduledPending}
                  canReviewerPublish={hasPublishPermission}
                  publishBlocked={reviewerPublishBlocked}
                  publishHasMoreSteps={hasChecklistStep}
                  publishNote={
                    unstartedExperiments.length ? (
                      <>
                        Publishing doesn&apos;t start{" "}
                        {experimentLinks(unstartedExperiments)}.{" "}
                        {unstartedExperiments.length === 1
                          ? "Start it from its experiment page."
                          : "Start them from their experiment pages."}
                      </>
                    ) : null
                  }
                  isBlockedContributor={!!isBlockedContributor}
                  onSuccess={async (opts) => {
                    setArmedPublishMissed(null);
                    let armedPublish = false;
                    if (opts?.publish) {
                      if (hasChecklistStep) {
                        setAfterApproval("checklist");
                      } else if (!revisionAutoPublishArmed) {
                        setAfterApproval("publish");
                      } else {
                        armedPublish = true;
                      }
                    }
                    await mutate();
                    await revisionLogRef?.current?.mutateLog();
                    if (armedPublish) await confirmArmedPublish();
                  }}
                  trigger={
                    <Button
                      // Outline once publishing is live or armed on a schedule —
                      // either way review is no longer the primary action.
                      variant={
                        state.submitAction === "publish" &&
                        state.ctaEnabled &&
                        canDoPrimary
                          ? "outline"
                          : undefined
                      }
                      className={publishStyles.action}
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

            {/* Rebase/conflict affordance must stay reachable when the publish
              section is hidden (a conflicted or not-yet-approved draft) —
              without this, a conflicted draft dead-ends: no notice, no
              "Fix conflicts", no rebase, just "waiting for a reviewer". */}
            {/* DivergenceNotice renders nothing for an up-to-date draft with a
              fresh approval — mirror that here so the box doesn't draw its
              margin around nothing. */}
            {!showPublishSection &&
              revision &&
              governance &&
              (governance.divergence !== "current" ||
                governance.staleApproval) && (
                <Box mt={reviewTodo ? "0" : "4"}>
                  <DivergenceNotice
                    todo={!!reviewTodo}
                    governance={governance}
                    liveVersion={feature.version}
                    baseVersion={revision.baseVersion}
                    onUpdateFromLive={onUpdateFromLive}
                    updating={rebasing}
                    canRebase={permissionsUtil.canEditFeatureDrafts(feature)}
                    onResolveConflicts={() => setResolveConflicts(true)}
                    approvedAt={approvedAt}
                    revisionsSinceApproval={revisionsSinceApproval}
                  />
                </Box>
              )}

            {(() => {
              const continueLabel = "Continue to Publish →";

              // A pending schedule does not block publishing: the server answers
              // with a warning the "Save anyway?" retry acknowledges, and the
              // schedule is cancelled by the publish.
              const publishEnabled =
                state.submitAction === "publish" &&
                state.ctaEnabled &&
                canDoPrimary;

              const continueEnabled =
                continueToPublish && state.ctaEnabled && canDoPrimary;

              const primaryFooterEnabled = continueToPublish
                ? continueEnabled
                : publishEnabled;

              const primaryFooterLabel = continueToPublish
                ? continueLabel
                : onlyScheduledSelected && !scheduledPending
                  ? scheduleToStartLabel(scheduledStartDay)
                  : scheduledPending
                    ? "Publish immediately"
                    : "Publish now";

              {
                /* Unified auto-publish arming: one checkbox + a mode selector
                 ("when approved" vs "on a specific date" are mutually exclusive),
                 rendered just above the primary CTA so it reads as related. */
              }
              const autoPublishArming = showAutoPublishEditable ? (
                // Extra bottom margin separates the schedule widget from the admin
                // bypass checkbox + Publish CTA group that follows; from a
                // summary it sits with its button.
                <Box mb={dateOnly ? "4" : "5"}>
                  <Flex align="center" gap="1">
                    <Checkbox
                      label="Automatically publish"
                      weight="regular"
                      disabled={savingSchedule}
                      value={autoPublishArmed}
                      setValue={(val) => doSetAutoPublishArmed(!!val)}
                    />
                    {offerWhenApproved && canArmOnDate ? (
                      <SelectField
                        // Out of any popover, whose transform would offset a fixed menu.
                        portalMenu
                        containerClassName="select-dropdown-underline mb-0"
                        value={effectivePublishMode}
                        disabled={savingSchedule}
                        isSearchable={false}
                        sort={false}
                        containerStyles={{
                          control: (s) => ({ ...s, fontSize: 14 }),
                          singleValue: (s) => ({ ...s, fontSize: 14 }),
                          menu: (s) => ({ ...s, whiteSpace: "nowrap" }),
                        }}
                        options={[
                          {
                            label: "when approved",
                            value: "approve",
                          },
                          {
                            label: "on a specific date",
                            value: "date",
                          },
                        ]}
                        onChange={(v) =>
                          doSetPublishMode(v as "approve" | "date")
                        }
                      />
                    ) : (
                      // One mode is open: the persisted "when approved" arm,
                      // or a date ("when approved" would just publish now).
                      <Text size="md">
                        {effectivePublishMode === "approve"
                          ? "when approved"
                          : "on a specific date"}
                      </Text>
                    )}
                  </Flex>
                  {armedLaunchWarning}
                  {armedChecklistWarning}
                  {scheduleError && effectivePublishMode === "approve" && (
                    <Callout status="error" mt="2">
                      <MarkdownLinks text={scheduleError} />
                    </Callout>
                  )}
                  {autoPublishArmed && effectivePublishMode === "date" && (
                    <Box mt="2" ml="4">
                      {hasScheduledRevisions ? (
                        <>
                          <DatePicker
                            date={scheduleDate || undefined}
                            setDate={(d) =>
                              setScheduleDate(d ? d.toISOString() : "")
                            }
                            precision="datetime"
                            timeZone="local"
                            disableBefore={new Date().toISOString()}
                          />
                          {revision?.scheduledPublishAt &&
                            scheduledPending &&
                            scheduleDate ===
                              new Date(
                                revision.scheduledPublishAt,
                              ).toISOString() && (
                              <HelperText status="success" size="sm" mt="2">
                                {isScheduledPublishLockActive(revision)
                                  ? "Scheduled to publish at this time"
                                  : "Scheduled to publish at this time once approved"}
                              </HelperText>
                            )}
                          <Flex align="center" gap="1" mt="2">
                            <Checkbox
                              label="Lock edits to"
                              weight="regular"
                              value={scheduleLockEnabled}
                              setValue={(v) => setScheduleLockEnabled(!!v)}
                            />
                            <SelectField
                              // Out of any popover, whose transform would offset a fixed menu.
                              portalMenu
                              containerClassName="select-dropdown-underline mb-0"
                              value={scheduleLockScope}
                              disabled={savingSchedule}
                              isSearchable={false}
                              sort={false}
                              containerStyles={{
                                control: (s) => ({ ...s, fontSize: 14 }),
                                singleValue: (s) => ({ ...s, fontSize: 14 }),
                              }}
                              options={[
                                { label: "this feature", value: "feature" },
                                { label: "this draft", value: "draft" },
                              ]}
                              onChange={(v) =>
                                setScheduleLockScope(v as "draft" | "feature")
                              }
                            />
                          </Flex>
                          {canBypassScheduleApproval && (
                            <Box mt="2">
                              <Checkbox
                                label={
                                  <span style={{ color: "var(--red-11)" }}>
                                    Admin: allow scheduled publish to bypass
                                    checks
                                  </span>
                                }
                                weight="regular"
                                value={scheduleBypassApproval}
                                setValue={(v) => setScheduleBypassApproval(!!v)}
                              />
                              {dateWaitsOnReview && !scheduleBypassApproval && (
                                <HelperText status="info" size="sm" mt="2">
                                  Submit this draft for review to schedule it
                                  without bypassing checks
                                </HelperText>
                              )}
                            </Box>
                          )}
                        </>
                      ) : (
                        <PremiumTooltip commercialFeature="scheduled-revisions">
                          <Text size="sm" as="div">
                            Upgrade to publish on a specific date.
                          </Text>
                        </PremiumTooltip>
                      )}
                      {scheduleError && (
                        <Callout status="error" mt="2">
                          <MarkdownLinks text={scheduleError} />
                        </Callout>
                      )}
                      {/* Unchecking "Automatically publish" cancels the schedule;
                      the read-only card below carries Cancel + Change. */}
                    </Box>
                  )}
                </Box>
              ) : showManagerScheduleReadonly && revision ? (
                // Armed + not editing: owners see the read-only card with Cancel
                // and Change (guards against accidental edits).
                renderScheduleCard({
                  onChange: canArmOnDate
                    ? () => setEditingSchedule(true)
                    : undefined,
                  onCancel: () => doSetAutoPublishArmed(false),
                })
              ) : showAutoPublishReadonly && revision && scheduledPending ? (
                // Read-only card: viewers without publish authority see no controls;
                // an admin-armed schedule offers Cancel (to publishers) but never an
                // inline Change — it must be canceled and re-armed.
                renderScheduleCard(
                  scheduleArmedByAdmin
                    ? {
                        onCancel: canCancelAdminSchedule
                          ? () => doSetAutoPublishArmed(false)
                          : undefined,
                        note: "Armed by an admin (approval bypassed). Cancel and re-arm to change it.",
                      }
                    : {},
                )
              ) : launchesExperiments &&
                holdsSchedulePublish &&
                (actionsOnly || !experimentsStep) ? (
                // Publishing later is the experiment's start to schedule, so
                // the option shows, off, with where to schedule it instead.
                <Box mt="5" mb="3">
                  <Checkbox
                    label="Automatically publish on a specific date"
                    weight="regular"
                    disabled
                    value={false}
                    setValue={() => {}}
                    descriptionSize="sm"
                    description={
                      <>
                        {startsThisDraft.length > 0 && (
                          <>
                            This draft publishes when{" "}
                            {startsThisDraft.length > 1 && "any of "}
                            {experimentLinks(startsThisDraft)} starts. To
                            publish it later, schedule{" "}
                            {startsThisDraft.length === 1 ? "its" : "a"} start
                            instead.
                          </>
                        )}
                        {startsThisDraft.length > 0 &&
                          startsOtherDraft.length > 0 &&
                          " "}
                        {startsOtherDraft.length > 0 && (
                          <>
                            Starting {experimentLinks(startsOtherDraft)}{" "}
                            won&apos;t publish this draft.
                          </>
                        )}
                      </>
                    }
                  />
                </Box>
              ) : null;

              const scheduleButton = (
                <Button
                  onClick={doSchedule}
                  loading={savingSchedule}
                  disabled={!scheduleDate || !scheduleSavesOnItsOwn}
                  className={publishStyles.action}
                >
                  {scheduledPending ? "Update schedule" : "Schedule publish"}
                </Button>
              );

              return (
                <>
                  {/* Step CTA: Request Review / Submit Review / Next. The arming
                  control renders here for drafts (no publish section yet). */}
                  {isStepAction && (
                    <Box mt="4">
                      {!showPublishSection && publishFailure}
                      {!showPublishSection && autoPublishArming}
                      <Button
                        variant="soft"
                        onClick={doSubmit}
                        loading={submitting}
                        // Requesting review is a draft action, and the endpoint
                        // gates on draft authority — so a publish- or review-only
                        // role must not be offered it.
                        disabled={!state.ctaEnabled || !canAdvanceDraft}
                        className={publishStyles.action}
                      >
                        {state.ctaLabel}
                      </Button>
                      {state.submitAction === "request-review" &&
                        !canAdvanceDraft && (
                          <PermissionBlocker mt="2">
                            You don&apos;t have permission to mark this draft
                            ready for review.
                          </PermissionBlocker>
                        )}
                    </Box>
                  )}

                  {showPublishToCome && (
                    <>
                      {publishFailure}
                      {autoPublishArming}
                      {scheduling
                        ? scheduleButton
                        : publishPlaceholder && (
                            <Button disabled className={publishStyles.action}>
                              Publish
                            </Button>
                          )}
                    </>
                  )}

                  {/* Publish section: divider, optional admin bypass, the
                  primary publish button. Hidden for not-yet-approved drafts
                  unless an admin can bypass — then Submit for review stands alone. */}
                  {showPublishSection && (
                    <Box
                      // Without the divider, still clear of a step action above.
                      // A checklist's last check is ruled off from it already.
                      mt={publishDivider ? "4" : isStepAction ? "3" : undefined}
                      pt={publishDivider ? "4" : undefined}
                      style={
                        publishDivider
                          ? { borderTop: "1px solid var(--gray-a5)" }
                          : undefined
                      }
                    >
                      {/* Post-approval gates — the band above covers
                        pre-approval. Shown regardless of publish authority:
                        what gates the draft is worth knowing even to someone
                        who can't publish it. Hidden while the admin bypass is
                        checked — "blocked" next to an enabled Publish button
                        reads as a contradiction. */}
                      {publishGated && (
                        <Box mb={reviewTodo ? undefined : "4"}>
                          <ApprovalStatusBand
                            todo={reviewTodo}
                            teamRules={requiredTeams.rules}
                            projectRules={requiredProjects.all}
                            phase="gated"
                            footprint={reviewFootprint}
                            unmet={
                              requiredTeams.satisfied ? [] : requiredTeams.unmet
                            }
                            unmetProjects={requiredProjects.unmet}
                            coverageMessage={coverageBlockMessage}
                          />
                        </Box>
                      )}

                      {/* Divergence/rebase notice renders above the publish button
                    so users consider rebasing before reaching for Publish. */}
                      {governance && (
                        <DivergenceNotice
                          todo={!!reviewTodo}
                          governance={governance}
                          liveVersion={feature.version}
                          baseVersion={revision.baseVersion}
                          onUpdateFromLive={onUpdateFromLive}
                          updating={rebasing}
                          canRebase={permissionsUtil.canEditFeatureDrafts(
                            feature,
                          )}
                          onResolveConflicts={() => setResolveConflicts(true)}
                          approvedAt={approvedAt}
                          revisionsSinceApproval={revisionsSinceApproval}
                        />
                      )}

                      {/* Arming control sits below the separator so it reads as
                    related to the Publish button. */}
                      {publishFailure}
                      {autoPublishArming}

                      {/* Merge conflicts are never admin-overridable — hide the
                    bypass checkbox entirely while one exists. */}
                      {canAdminPublish &&
                        !scheduling &&
                        mergeResult.success &&
                        (blockInfo?.overridable || adminPublish) && (
                          <Box mb="3">
                            <Checkbox
                              label={
                                <span style={{ color: "var(--red-11)" }}>
                                  Admin: bypass checks and publish now
                                </span>
                              }
                              weight="regular"
                              value={adminPublish}
                              setValue={(val) => {
                                setAdminPublish(!!val);
                                if (!val) toggleChecklistStep(false);
                              }}
                            />
                          </Box>
                        )}

                      {state.showChecklistAcknowledgment && (
                        <Box mb="3">
                          <Checkbox
                            label={`Bypass remaining To Do items and ${
                              onlyScheduledSelected
                                ? "schedule start"
                                : "publish"
                            }`}
                            weight="regular"
                            disabled={!canDoPrimary}
                            value={skipsChecklist}
                            setValue={(value) => setSkipsChecklist(!!value)}
                          />
                        </Box>
                      )}

                      {scheduling ? (
                        scheduleButton
                      ) : (
                        <>
                          <Button
                            onClick={
                              primaryFooterEnabled ? doSubmit : undefined
                            }
                            loading={
                              submitting &&
                              (state.submitAction === "publish" ||
                                continueToPublish)
                            }
                            disabled={!primaryFooterEnabled}
                            icon={
                              state.ctaLocked ? <PiLockSimple /> : undefined
                            }
                            className={publishStyles.action}
                            style={{
                              marginTop: scheduledPending
                                ? "var(--space-4)"
                                : undefined,
                            }}
                          >
                            {primaryFooterLabel}
                          </Button>
                        </>
                      )}

                      {/* ── Uniform status displays for the publish state ──
                    All callouts use the same size, spacing, and chrome so
                    the column doesn't read as a pile of differently-styled
                    messages. Stacked in priority order: ramps, errors, and
                    finally the "no review needed" note. */}
                      <Flex
                        direction="column"
                        gap="2"
                        mt="3"
                        className={publishStyles.notes}
                      >
                        {/* First in the stack: a disabled CTA with no reason
                          reads as a bug. */}
                        {!hasPublishPermission && (
                          <PermissionBlocker>
                            {holdsStagedTargeting
                              ? "You don't have permission to publish this draft."
                              : stagedTargetingOptedOut
                                ? "One or more of the Projects this draft adds don't allow targeting from other Projects' Feature Flags. Remove them to publish."
                                : "You don't have permission to target one or more of the Projects this draft adds. Remove them, or ask someone who can target them to publish."}
                          </PermissionBlocker>
                        )}

                        {experimentsStep && checklistBlocked && (
                          <HelperText status="error" size="sm">
                            Complete the Must resolve items to{" "}
                            {onlyScheduledSelected
                              ? "schedule the start"
                              : "publish"}
                            .
                          </HelperText>
                        )}

                        {linkedRamps.map((ramp) => (
                          <Callout key={ramp.id} status="info" size="sm">
                            Publishing this draft will activate ramp schedule{" "}
                            <strong>{ramp.name}</strong>. The ramp will begin
                            once this revision is live.
                          </Callout>
                        ))}

                        {!hasChanges &&
                          (isStranded ? (
                            <Callout status="warning" size="sm">
                              This revision is already live but was never marked
                              published — an earlier publish didn&apos;t finish.
                              Publish it to reconcile; don&apos;t discard it, or
                              the Feature Flag will keep serving a revision it
                              reports as unpublished.
                            </Callout>
                          ) : (
                            <Callout status="info" size="sm">
                              No changes to publish. Discard the draft or add
                              changes first.
                            </Callout>
                          ))}

                        {featureLockedBySchedule && !adminPublish && (
                          <Callout status="warning" size="sm">
                            Another draft
                            {lockingScheduledSibling?.version
                              ? ` (revision ${lockingScheduledSibling.version})`
                              : ""}{" "}
                            is scheduled to publish and has locked publishing of
                            other drafts. Cancel that schedule to publish this
                            revision.
                          </Callout>
                        )}

                        {!reviewTodo &&
                          !requireReviews &&
                          !experimentsStep &&
                          !blockInfo && <NoReviewNote />}
                      </Flex>

                      {experimentsStep && !actionsOnly && (
                        <Box mt="2">
                          <LinkButton
                            color="link"
                            onClick={() => toggleChecklistStep(false)}
                          >
                            <FaArrowLeft /> Back
                          </LinkButton>
                        </Box>
                      )}
                    </Box>
                  )}

                  {/* Errors render outside the publish section so request-review
                  failures stay visible even when that section is hidden. */}
                  {(submitError || secondaryError || armedPublishNotice) && (
                    <Flex
                      direction="column"
                      gap="2"
                      mt="3"
                      className={publishStyles.notes}
                    >
                      {armedPublishNotice && (
                        <Callout status="warning" size="sm">
                          Approved, but not published. {armedPublishNotice}
                        </Callout>
                      )}
                      {submitError && (
                        <ErrorDisplay
                          error={submitError}
                          details={submitErrorDetails}
                          maxLines={12}
                        />
                      )}
                      {secondaryError && (
                        <Callout status="error" size="sm">
                          <MarkdownLinks text={secondaryError} />
                        </Callout>
                      )}
                    </Flex>
                  )}
                </>
              );
            })()}
          </Box>
        )}
      </Box>
    </Box>
  );

  if (actionsOnly) {
    return (
      <>
        {conflictModal}
        {discardConfirmModal}
        {experimentsStep && changesColumn}
        {actionsColumn}
      </>
    );
  }

  return pageWrapper(
    <>
      {conflictModal}
      {discardConfirmModal}
      {/* The experiments checklist step temporarily replaces the left column;
          ReviewHeader hides the sub-tabs (hideSubTabs) so the step reads as a
          focused flow. */}
      {mergeHeader}
      {columns(changesColumn, actionsColumn)}
    </>,
  );
}
