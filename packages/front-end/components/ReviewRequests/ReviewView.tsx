import {
  CSSProperties,
  Fragment,
  ReactNode,
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
} from "react";
import clsx from "clsx";
import { useRouter } from "next/router";
import { isActiveDraftStatus, type RevisionStatus } from "shared/validators";
import { Box, Flex, IconButton, Separator } from "@radix-ui/themes";
import {
  PiCaretDown,
  PiCaretDownFill,
  PiCards,
  PiGitDiff,
  PiGitMergeBold,
  PiX,
} from "react-icons/pi";
import { date, formatShortAgo } from "shared/dates";
import { getFeatureAutopublishOnApproval } from "shared/util";
import {
  isAutopublishOnApprovalEnabled,
  isInReviewCycle,
  parseAnchor,
} from "shared/enterprise";
import { ShowCornerActions } from "@/components/Features/CornerActions";
import useApi from "@/hooks/useApi";
import { dismissLabel } from "@/components/Notifications/notificationParts";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import { pluralize } from "@/services/factTableColumns";
import { useAttempt } from "@/hooks/useAttempt";
import CommentComposer from "@/components/Comments/CommentComposer";
import { PanelSection } from "@/components/DetailsPanel";
import { PanelEditButton } from "@/components/DetailsPanelFields";
import Markdown from "@/components/Markdown/Markdown";
import { useClampHeight } from "@/components/ExpandableText";
import LoadingSpinner from "@/components/LoadingSpinner";
import ReviewCommentPopover from "@/components/Reviews/ReviewCommentPopover";
import { useRefreshNotifications } from "@/components/Notifications/useRefreshNotifications";
import type {
  ReviewEngine,
  ReviewRequestView,
  ReviewViewReviewer,
} from "@/components/Notifications/types";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import Link from "@/ui/Link";
import Button from "@/ui/Button";
import ConfirmDialog from "@/ui/ConfirmDialog";
import SegmentedControl from "@/ui/SegmentedControl";
import { useDiffFormat } from "@/components/Reviews/Feature/RevisionDiffUtils";
import Callout from "@/ui/Callout";
import HelperText from "@/ui/HelperText";
import {
  RebaseActionSlot,
  useRebaseActionHost,
} from "@/components/Reviews/rebaseAction";
import { TextField } from "@/ui/TextField";
import QuickEditButton, {
  revealsQuickEdit,
} from "@/components/Experiment/TabbedPage/QuickEditButton";
import {
  revisionStatusBadgeVariant,
  revisionStatusColor,
  revisionStatusIcon,
  revisionStatusLabel,
} from "@/components/Reviews/RevisionStatusBadge";
import {
  OtherDraftsNav,
  SwitchToDraftNotice,
  type ReviewHeaderOtherDraft,
} from "@/components/Reviews/ReviewHeader";
import Badge from "@/ui/Badge";
import { DropdownMenu, DropdownMenuItem } from "@/ui/DropdownMenu";
import useMediaQuery from "@/hooks/useMediaQuery";
import useMyTeams from "@/hooks/useMyTeams";
import { PHONE_QUERY } from "@/components/Layout/constants";
import { revealWhenDrawn } from "./highlight";
import ReviewChanges, {
  CodeChangeSections,
  FeatureCodeChangeSections,
  ReviewCopyDiff,
} from "./ReviewChanges";
import { RevisionAbout, RevisionCoAuthors } from "./ReviewRail";
import { FeatureChangeSections } from "./ChangeCards";
import ReviewerList, { AskReviewers, PersonAvatar } from "./ReviewerList";
import { canRequestReviewNow } from "./reviewerAsks";
import ReviewScroll, {
  type ReviewPopover,
  type RibbonTools,
} from "./ReviewScroll";
import { useReviewHistory } from "./useReviewActivity";
import { reviewEndpoints, type ReviewEndpoints } from "./useReviewTarget";
import UnfinishedChecklistWarning from "./UnfinishedChecklistWarning";
import { entityNoun, reviewApiPath, reviewVersions } from "./utils";
import changeStyles from "./ChangeCards.module.scss";
import styles from "./ReviewView.module.scss";

// The host page's details column pads its right side by this much; the rail
// runs through it to the window's edge, as the page's own panel does.
const COLUMN_END = "var(--column-end)";

const DESCRIPTION_LINES = 8;

// Clamped after its first lines, so a long one doesn't push the changes away,
// with the way to the rest just under them.
function ClampedDescription({ markdown }: { markdown: string }) {
  const body = useRef<HTMLDivElement>(null);
  const bodyId = useId();
  const clampHeight = useClampHeight(body, DESCRIPTION_LINES);
  const [expanded, setExpanded] = useState(false);
  const clamped = clampHeight !== null && !expanded;
  return (
    <>
      <Box
        id={bodyId}
        className={clamped ? "fade-mask-bottom-1rem" : undefined}
        style={{
          maxHeight: clamped ? clampHeight : undefined,
          overflow: "hidden",
        }}
      >
        <Text as="div" size="sm" color="text-mid">
          <div ref={body} className={styles.prose}>
            <Markdown>{markdown}</Markdown>
          </div>
        </Text>
      </Box>
      {clampHeight !== null && (
        <div className={clsx(changeStyles.gap, styles.more)}>
          <span>Full description</span>
          <Link
            size="sm"
            aria-expanded={expanded}
            aria-controls={bodyId}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Hide" : "Show"}
          </Link>
        </div>
      )}
    </>
  );
}

function RevisionDescription({
  view,
  endpoints,
  refresh,
  comment,
}: {
  view: ReviewRequestView;
  endpoints: ReviewEndpoints;
  refresh: () => Promise<unknown>;
  comment: ReactNode;
}) {
  const { apiCall } = useAuth();
  const [editing, setEditing] = useState(false);
  const canEdit =
    view.permissions.canEditDescription && isActiveDraftStatus(view.status);
  if (!view.description && !canEdit) {
    return comment ? (
      <Flex justify="end" mt="3">
        {comment}
      </Flex>
    ) : null;
  }
  // Open only while it can still save: a draft published meanwhile closes it.
  if (editing && canEdit) {
    return (
      <>
        <Separator size="4" my="4" />
        <PanelSection title="Description" dense>
          <CommentComposer
            cta="Save"
            placeholder="Describe this revision..."
            initialValue={view.description}
            autofocus
            autofocusAtEnd
            allowEmpty
            compact
            onCancel={() => setEditing(false)}
            onSubmit={async (value) => {
              await apiCall(endpoints.description.url, {
                method: endpoints.description.method,
                body: endpoints.description.body(value.trim()),
              });
              await refresh();
              setEditing(false);
            }}
          />
        </PanelSection>
      </>
    );
  }
  return (
    <>
      <Separator size="4" mt="4" mb={view.description ? "4" : "3"} />
      {view.description ? (
        <>
          <PanelSection
            title="Description"
            dense
            action={
              canEdit && (
                <PanelEditButton
                  label="Edit description"
                  onClick={() => setEditing(true)}
                />
              )
            }
          >
            <ClampedDescription markdown={view.description} />
          </PanelSection>
          {comment && (
            <Flex justify="end" mt="3">
              {comment}
            </Flex>
          )}
        </>
      ) : (
        <Flex align="center" justify="between" gap="3">
          <Link onClick={() => setEditing(true)}>Add description</Link>
          {comment}
        </Flex>
      )}
    </>
  );
}

// Seen only by whoever is asked, by name or through a team, until they
// answer or dismiss it.
function AskNotice({
  ask,
  onDismiss,
}: {
  ask: ReviewViewReviewer;
  onDismiss: () => void;
}) {
  const { users, teams } = useUser();
  const asker = ask.askedById ? users.get(ask.askedById)?.name : undefined;
  const team =
    ask.type === "team"
      ? teams?.find((t) => t.id === ask.teamId)?.name
      : undefined;
  const whom = team ? `your team ${team}` : "you";
  const again = ask.previousState ? " again" : "";
  return (
    <>
      <HelperText status="info" size="sm">
        {asker
          ? `${asker} asked ${whom} to review this${again}`
          : `${team ? `Your team ${team} has` : "You've"} been asked to review this${again}`}
      </HelperText>
      <Tooltip content={dismissLabel(ask)}>
        <IconButton
          type="button"
          variant="ghost"
          color="gray"
          size="1"
          onClick={onDismiss}
          aria-label={dismissLabel(ask)}
        >
          <PiX />
        </IconButton>
      </Tooltip>
    </>
  );
}

function RevisionStateBadge({
  status,
  actions,
}: {
  status: RevisionStatus | "live";
  actions: ReviewStateAction[];
}) {
  const badge = (
    <Badge
      label={
        <Flex align="center" gap="1">
          {revisionStatusIcon(status)}
          {revisionStatusLabel(status)}
          {actions.length > 0 && <PiCaretDown aria-hidden />}
        </Flex>
      }
      size="md"
      radius="full"
      color={revisionStatusColor(status)}
      variant={revisionStatusBadgeVariant(status)}
    />
  );
  if (!actions.length) return badge;
  return (
    <DropdownMenu
      variant="soft"
      menuPlacement="start"
      trigger={
        <button type="button" className={styles.stateTrigger}>
          {badge}
        </button>
      }
    >
      {actions.map((a) => (
        <DropdownMenuItem
          key={a.label}
          color={a.color}
          disabled={!!a.disabledReason}
          tooltip={a.disabledReason}
          onClick={a.onSelect}
        >
          {a.label}
        </DropdownMenuItem>
      ))}
    </DropdownMenu>
  );
}

export type ReviewStateAction = {
  label: string;
  onSelect: () => void;
  color?: "red";
  // Shown, greyed out, with why.
  disabledReason?: string;
};

type HostProps = {
  // Where the rail sticks: under the host page's own fixed header and tabs.
  stickyTop?: number;
  // The host's own revision tools (revert, roll back), on the state badge.
  stateActions?: ReviewStateAction[];
  // Why the host page refuses to publish (e.g. a locked Config).
  publishBlockedReason?: string;
  // Newest first.
  otherDrafts?: ReviewHeaderOtherDraft[];
  // The host page's data, refreshed after anything changes here.
  onChange?: () => unknown;
};

export default function ReviewView({
  engine,
  refKey,
  ...host
}: {
  engine: ReviewEngine;
  refKey: string;
} & HostProps) {
  const { data, error, mutate } = useApi<{ review: ReviewRequestView }>(
    reviewApiPath(engine, refKey),
  );
  const refreshNotifications = useRefreshNotifications();
  const { onChange } = host;
  const refresh = async () => {
    const [latest] = await Promise.all([
      mutate(),
      refreshNotifications(),
      onChange?.(),
    ]);
    return latest?.review ?? null;
  };
  if (!data) {
    return error ? (
      <Box p="5">
        <Callout status="error">{error.message}</Callout>
      </Box>
    ) : (
      <LoadingSpinner />
    );
  }
  return (
    <ShowCornerActions.Provider value={false}>
      <ReviewContent
        key={`${engine}:${refKey}`}
        view={data.review}
        engine={engine}
        refKey={refKey}
        endpoints={reviewEndpoints(engine, refKey)}
        refresh={refresh}
        {...host}
      />
    </ShowCornerActions.Provider>
  );
}

function ReviewContent({
  view,
  engine,
  refKey,
  endpoints,
  refresh,
  stickyTop,
  stateActions: hostActions = [],
  publishBlockedReason,
  otherDrafts = [],
}: {
  view: ReviewRequestView;
  engine: ReviewEngine;
  refKey: string;
  endpoints: ReviewEndpoints;
  refresh: () => Promise<ReviewRequestView | null>;
} & HostProps) {
  const router = useRouter();
  const { apiCall } = useAuth();
  const { userId, organization, hasCommercialFeature } = useUser();
  const myTeams = useMyTeams();
  const history = useReviewHistory(view);

  const [editingTitle, setEditingTitle] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const {
    attempt,
    error: actionError,
    setError: setActionError,
  } = useAttempt();
  // The Summary's rebase, offered again beside the out-of-date notice.
  const [rebase, offerRebase] = useRebaseActionHost();
  const anchorParam =
    typeof router.query.anchor === "string" ? router.query.anchor : null;
  const anchor = parseAnchor(anchorParam);
  // A comment deep link: ?comment=<id> or ?anchor=comment:<id>.
  const linkedComment =
    typeof router.query.comment === "string"
      ? router.query.comment
      : anchor?.type === "comment"
        ? anchor.id
        : null;
  // A link that names a change (a bell row on a rule comment) also brings
  // that change into view.
  useEffect(() => {
    const linked = parseAnchor(anchorParam);
    if (!linked || linked.type === "comment") return;
    return revealWhenDrawn(linked);
  }, [anchorParam]);

  const noun = entityNoun(view.parent.type);
  // Untitled, it would repeat the entity's name the page already heads with.
  const title =
    view.title ||
    (view.versions.draft !== null
      ? `Revision ${view.versions.draft}`
      : view.name);
  const active = isActiveDraftStatus(view.status);
  const draftsInReview = otherDrafts.filter((d) =>
    isInReviewCycle(d.badge.status),
  );
  const liveVersion = view.versions.live ?? 0;
  const promotesDrafts = !active && draftsInReview.length > 0;
  const changesFrom = reviewVersions(view);

  const p = view.permissions;
  const canRecall = p.canRecall && isInReviewCycle(view.status);
  const canReopen = p.canReopen && view.status === "discarded";
  // Review leads for whoever it's asked of, by name or through a team; for
  // everyone else it's secondary.
  const myAsk = view.reviewers.find(
    (r) =>
      r.state === "awaiting" &&
      (r.type === "user"
        ? r.userId === userId
        : myTeams.some((t) => t.id === r.teamId)),
  );
  const reviewAskedOfMe = !!myAsk;
  const lastActivity = [
    view.opened,
    ...view.comments.map((c) => c.dateCreated),
    ...history.events.map((e) => e.date),
  ]
    .filter((d): d is string => !!d)
    .sort((a, b) => new Date(b).getTime() - new Date(a).getTime())
    .at(0);
  const changesLine =
    (view.versions.base ?? 0) > 0 && view.versions.draft !== null
      ? `${changesFrom.before} → ${changesFrom.after}`
      : null;
  // When the review opened, and last moved if it has since, beside its author.
  const dates = [
    view.opened ? { label: "opened", at: view.opened } : null,
    lastActivity && lastActivity !== view.opened
      ? { label: "updated", at: lastActivity }
      : null,
  ].flatMap((d) => (d ? [d] : []));

  const post = (url: string, body?: string) => () =>
    attempt(async () => {
      await apiCall(url, { method: "POST", ...(body ? { body } : {}) });
      await refresh();
    });

  const requestReview = post(
    endpoints.requestReview.url,
    endpoints.requestReview.body(view.description),
  );

  const askNotice = myAsk &&
    !myAsk.askAnswered &&
    isInReviewCycle(view.status) && (
      <AskNotice
        ask={myAsk}
        onDismiss={post(`${endpoints.base}/dismiss-ask`)}
      />
    );

  const saveTitle = async () => {
    const next = (editingTitle ?? "").trim();
    setEditingTitle(null);
    if (!next || next === title) return;
    await attempt(async () => {
      await apiCall(endpoints.title.url, {
        method: endpoints.title.method,
        body: endpoints.title.body(next),
      });
      await refresh();
    });
  };

  const titleBlock = (
    <div className={clsx(styles.title, revealsQuickEdit)}>
      {editingTitle !== null ? (
        <TitleField
          value={editingTitle}
          onChange={setEditingTitle}
          onSave={saveTitle}
          onCancel={() => setEditingTitle(null)}
        />
      ) : (
        <Heading
          as="h2"
          size="xl"
          narrowSize="lg"
          weight="medium"
          color="text-high"
          overflowWrap="anywhere"
          mb="0"
        >
          {title}
          {p.canEditTitle && active && (
            <>
              {/* Keeps the pencil on the title's last line. */}
              {"\u2060"}
              <span className={styles.pencil}>
                <QuickEditButton
                  label="Edit title"
                  onClick={() => setEditingTitle(title)}
                />
              </span>
            </>
          )}
        </Heading>
      )}
    </div>
  );

  const currentVerdicts = view.verdicts.filter((v) => !v.stale);
  const approvals = currentVerdicts.filter(
    (v) => v.decision === "approved",
  ).length;
  const changeRequests = currentVerdicts.length - approvals;
  const recallUrl = `${endpoints.base}/recall-review`;

  const stateActions: ReviewStateAction[] = [
    ...(view.status === "draft" && canRequestReviewNow(view)
      ? [
          {
            label: "Mark ready for review",
            onSelect: requestReview,
          },
        ]
      : []),
    ...(canRecall
      ? [
          currentVerdicts.length
            ? {
                label: "Revert to draft (discards reviews)",
                onSelect: () => setConfirmingDiscard(true),
                color: "red" as const,
              }
            : {
                label: "Revert to draft",
                onSelect: post(recallUrl),
                color: "red" as const,
              },
        ]
      : []),
    ...(canReopen
      ? [
          {
            label: "Reopen as draft",
            onSelect: post(`${endpoints.base}/reopen`),
          },
        ]
      : []),
    ...hostActions,
  ];

  // Marking it ready offers review only once the reviewer picker closes.
  const canReview =
    !inviting &&
    isInReviewCycle(view.status) &&
    view.author?.id !== userId &&
    (p.canRequestChanges || p.canComment);
  const phone = useMediaQuery(PHONE_QUERY);
  const [diffFormat, setDiffFormat] = useDiffFormat();
  const formatValue = diffFormat === "formatted" ? "formatted" : "json";
  const autopublishOnApproval =
    hasCommercialFeature("require-approvals") &&
    (view.target.type === "feature"
      ? getFeatureAutopublishOnApproval(organization.settings?.requireReviews, {
          project: view.projectId ?? undefined,
        })
      : isAutopublishOnApprovalEnabled(
          organization.settings,
          view.target.type,
          view.projectId ? [view.projectId] : [],
        ));
  const reviewPopover: ReviewPopover = (trigger, opts) => (
    <ReviewCommentPopover
      submitUrl={endpoints.commentUrl}
      onSubmit={
        engine === "generic"
          ? async (decision, comment) => {
              await apiCall(`${endpoints.base}/review`, {
                method: "POST",
                body: JSON.stringify({ decision, comment }),
              });
            }
          : undefined
      }
      canComment={p.canComment}
      canRequestChanges={p.canRequestChanges}
      canApprove={p.canApprove}
      // The two verdicts differ only by blockSelfApproval.
      isBlockedContributor={p.canRequestChanges && !p.canApprove}
      storageKey={`review-draft:${engine}:${refKey}`}
      allowPublishOnApprove={autopublishOnApproval}
      autoPublishArmed={view.schedule.autoPublishOnApproval}
      autoPublishScheduled={!!view.schedule.scheduledPublishAt}
      publishBlocked={view.divergence || !!publishBlockedReason}
      canReviewerPublish={p.canPublish}
      autoPublish={{
        base: endpoints.base,
        entityNoun: noun,
        whenApproved: autopublishOnApproval,
        note:
          engine === "feature"
            ? (chosen) => (
                <UnfinishedChecklistWarning view={view} show={chosen} />
              )
            : undefined,
      }}
      onSuccess={async (result) => {
        const latest = await refresh();
        // Either way the approval stands, so say what didn't follow it.
        if (result?.autoPublishError) {
          setActionError(
            `Your approval is in, but this draft isn't set to publish. ${result.autoPublishError}`,
          );
        } else if (
          result?.publish &&
          latest?.status === "approved" &&
          (!latest.publish.requiresReview || latest.publish.satisfied)
        ) {
          setActionError(
            "Your approval is in, but the draft didn't publish on its own. Publish it directly instead.",
          );
        } else {
          setActionError(null);
        }
      }}
      decisionOnOpen={opts?.decisionOnOpen}
      edit={opts?.edit}
      side={opts?.side}
      // On a phone, every way in opens the form as a sheet.
      sheet={phone}
      trigger={trigger}
    />
  );

  // The next step for this viewer, one click from anywhere in the review: it
  // lands on the publish controls.
  const publishable = active && p.canPublish;
  const reviewMet = !view.publish.requiresReview || view.publish.satisfied;
  const canRequestNow = canRequestReviewNow(view);
  const canPublishNow = publishable && (reviewMet || p.canBypassApproval);
  const quickAction = ({ publishPopover }: RibbonTools) => {
    // Saying it's ready is the author's call first.
    const readyVariant = view.author?.id === userId ? "solid" : "outline";
    if (canRequestNow && !p.canManageAsks)
      return (
        <Button variant={readyVariant} onClick={requestReview}>
          Ready for review
        </Button>
      );
    // Requests review at once, then asks people while the picker is open;
    // it stays put as the status changes under it.
    if (inviting || canRequestNow)
      return (
        <AskReviewers
          view={view}
          mutate={refresh}
          status={
            actionError ? (
              <HelperText status="error">{actionError}</HelperText>
            ) : canRequestNow ? (
              <HelperText status="neutral" icon={<LoadingSpinner />}>
                Marking as ready for review…
              </HelperText>
            ) : (
              <HelperText status="success">
                Marked as ready for review
              </HelperText>
            )
          }
          sheet={phone}
          onOpenChange={(open) => {
            setInviting(open);
            if (open && canRequestNow) requestReview();
          }}
          trigger={
            // Submitted the moment it's clicked, while you pick who to ask.
            inviting ? (
              <Button variant="outline" disabled>
                Ready for review
              </Button>
            ) : (
              <Button variant={readyVariant}>Ready for review</Button>
            )
          }
        />
      );
    if (!canPublishNow) return null;
    return publishPopover(
      <Button
        variant={reviewMet && !reviewAskedOfMe ? "solid" : "outline"}
        className={styles.menuButton}
        icon={<PiCaretDownFill size={12} />}
        iconPosition="right"
      >
        Publish
      </Button>,
    );
  };

  // The revision picker above already states the revision's status.
  const ribbonActions = (tools: RibbonTools) => (
    <>
      <Box mr="auto">
        {!phone && (
          <Box className={styles.formatSegments}>
            <SegmentedControl
              aria-label="Show changes as"
              borderless
              value={formatValue}
              setValue={setDiffFormat}
              options={[
                {
                  value: "formatted",
                  ariaLabel: "Changes",
                  label: "Changes",
                },
                {
                  value: "json",
                  ariaLabel: "Raw diff",
                  label: "Raw diff",
                },
              ]}
            />
          </Box>
        )}
        {/* On a phone, or short of room, the same choice as icons, over the
            name of the one picked. */}
        <Box
          className={clsx(styles.formatIcons, !phone && styles.formatNarrow)}
        >
          <SegmentedControl
            aria-label="Show changes as"
            borderless
            narrow
            cycle
            value={formatValue}
            setValue={setDiffFormat}
            options={[
              {
                value: "formatted",
                ariaLabel: "Changes",
                label: <PiCards size={20} />,
              },
              {
                value: "json",
                ariaLabel: "Raw diff",
                label: <PiGitDiff size={20} />,
              },
            ]}
          />
          <div
            className={styles.formatLabel}
            aria-hidden
            onClick={() =>
              setDiffFormat(formatValue === "json" ? "formatted" : "json")
            }
          >
            {formatValue === "json" ? "Raw diff" : "Changes"}
          </div>
        </Box>
      </Box>
      {canReview &&
        (tools.verdictMenu ??
          reviewPopover(
            <Button
              variant={reviewAskedOfMe ? "solid" : "outline"}
              className={clsx(
                styles.menuButton,
                canRequestNow
                  ? styles.besideReady
                  : canPublishNow && styles.besidePublish,
              )}
              icon={<PiCaretDownFill size={12} />}
              iconPosition="right"
            >
              <span className={styles.reviewLabel}>Submit review</span>
              <span className={styles.reviewLabelShort}>Review</span>
            </Button>,
          ))}
      {quickAction(tools)}
    </>
  );

  return (
    <RebaseActionSlot.Provider value={offerRebase}>
      <Box
        style={{
          marginRight: `calc(-1 * ${COLUMN_END})`,
          width: `calc(100% + ${COLUMN_END})`,
        }}
        data-review-view={`${engine}:${refKey}`}
      >
        <ReviewScroll
          view={view}
          endpoints={endpoints}
          refresh={refresh}
          history={history}
          stickyTop={stickyTop}
          versions={changesLine}
          copyDiff={
            <ReviewCopyDiff
              view={view}
              entityName={view.parent.name || view.name}
              entityNoun={noun}
            />
          }
          ribbonActions={ribbonActions}
          reviewPopover={reviewPopover}
          canReview={canReview}
          publishBlockedReason={publishBlockedReason}
          linkedComment={linkedComment}
          about={<RevisionAbout view={view} title={title} />}
          notice={askNotice}
          otherDrafts={
            otherDrafts.length > 0
              ? {
                  promoted: promotesDrafts,
                  content: promotesDrafts ? (
                    <SwitchToDraftNotice
                      drafts={draftsInReview}
                      liveVersion={liveVersion}
                    />
                  ) : (
                    <OtherDraftsNav
                      drafts={otherDrafts}
                      liveVersion={liveVersion}
                      compact
                    />
                  ),
                }
              : null
          }
          heading={(people, comment) => (
            <Box>
              <div className={styles.titleRow}>
                {titleBlock}
                <div className={styles.titleBadge}>
                  <RevisionStateBadge
                    status={
                      view.versions.live !== null &&
                      view.versions.live === view.versions.draft
                        ? "live"
                        : view.status === "merged"
                          ? "published"
                          : (view.status as RevisionStatus)
                    }
                    actions={stateActions}
                  />
                </div>
              </div>
              {(view.author || dates.length > 0) && (
                <Flex align="center" gap="2" wrap="wrap" mt="2" mb="3">
                  {view.author && <PersonAvatar name={view.author.name} />}
                  <Text size="sm" color="text-low">
                    {view.author && (
                      <Text weight="medium" color="text-high" size="sm">
                        {view.author.name}{" "}
                      </Text>
                    )}
                    {dates.map((d, i) => (
                      <Fragment key={d.label}>
                        {i > 0 && " ("}
                        <Tooltip content={date(d.at)}>
                          <span>
                            {d.label} {formatShortAgo(new Date(d.at))}
                          </span>
                        </Tooltip>
                        {i > 0 && ")"}
                      </Fragment>
                    ))}
                  </Text>
                </Flex>
              )}
              {/* Without the outline, who wrote and reviews it is here, as it
                lists them. */}
              {people && (
                <Flex direction="column" gap="3" mt="5">
                  <RevisionCoAuthors view={view} />
                  <ReviewerList view={view} mutate={refresh} sheet={phone} />
                </Flex>
              )}
              <RevisionDescription
                view={view}
                endpoints={endpoints}
                refresh={refresh}
                comment={comment}
              />
            </Box>
          )}
          notices={
            <>
              {actionError && (
                <Callout status="error" size="sm" mb="3">
                  {actionError}
                </Callout>
              )}
              {(view.divergence || rebase) && (
                <Flex align="center" justify="between" gap="3" mt="3">
                  <HelperText
                    status={rebase?.conflict ? "error" : "warning"}
                    icon={<PiGitMergeBold />}
                  >
                    {rebase?.conflict
                      ? "Live has changed since this draft was created, and some changes conflict"
                      : "Live has changed since this draft was created"}
                  </HelperText>
                  {rebase?.run && (
                    <Button
                      variant="outline"
                      color={rebase.conflict ? "red" : "violet"}
                      size="sm"
                      loading={rebase.loading}
                      onClick={rebase.run}
                    >
                      {rebase.conflict ? "Fix conflicts" : "Rebase with live"}
                    </Button>
                  )}
                </Flex>
              )}
              {rebase?.error && (
                <HelperText status="error" mt="2">
                  {rebase.error}
                </HelperText>
              )}
            </>
          }
          changes={(comment) => {
            const onComment = p.canComment ? comment : undefined;
            return diffFormat !== "formatted" ? (
              view.engine === "feature" ? (
                <FeatureCodeChangeSections view={view} onComment={onComment} />
              ) : (
                <CodeChangeSections view={view} onComment={onComment} />
              )
            ) : view.engine === "feature" ? (
              <FeatureChangeSections ctx={{ view, onComment }} />
            ) : (
              <ReviewChanges view={view} onComment={onComment} />
            );
          }}
        />
      </Box>
      {confirmingDiscard && (
        <ConfirmDialog
          title="Revert to draft?"
          content={`This discards ${[
            approvals && pluralize(approvals, "approval"),
            changeRequests && pluralize(changeRequests, "change request"),
          ]
            .filter(Boolean)
            .join(" and ")}, so reviewers will need to review again`}
          yesText="Revert to draft"
          color="red"
          onConfirm={async () => {
            await apiCall(recallUrl, { method: "POST" });
            setConfirmingDiscard(false);
            await refresh();
          }}
          onCancel={() => setConfirmingDiscard(false)}
        />
      )}
    </RebaseActionSlot.Provider>
  );
}

// The title renamed in place, in its own type: Enter or clicking away saves,
// Escape puts it back.
function TitleField({
  value,
  onChange,
  onSave,
  onCancel,
}: {
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const sizer = useRef<HTMLSpanElement>(null);
  const [textWidth, setTextWidth] = useState(0);
  // Closing removes the field, which can blur it: that isn't a second close.
  const closed = useRef(false);
  const close = (save: boolean) => {
    if (closed.current) return;
    closed.current = true;
    if (save) onSave();
    else onCancel();
  };
  useLayoutEffect(() => {
    if (sizer.current) setTextWidth(sizer.current.offsetWidth);
  }, [value]);
  return (
    <div
      className={styles.titleField}
      style={{ "--title-text-width": `${textWidth}px` } as CSSProperties}
    >
      <span ref={sizer} className={styles.sizer} aria-hidden>
        {value}
      </span>
      <TextField
        multiline
        autoFocus
        aria-label="Title"
        className={styles.field}
        value={value}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={() => close(true)}
        onChange={(e) => onChange(e.target.value.replace(/\n/g, " "))}
        onKeyDown={(e) => {
          // An IME's Enter picks a candidate; 229 is Safari's, after compositionend.
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter") {
            e.preventDefault();
            close(true);
          } else if (e.key === "Escape") {
            e.preventDefault();
            close(false);
          }
        }}
      />
    </div>
  );
}
