import { ReactNode, useEffect, useState } from "react";
import { useRouter } from "next/router";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import {
  PiCaretDown,
  PiCards,
  PiGitDiff,
  PiGitMergeBold,
  PiPencilSimple,
  PiUserPlus,
} from "react-icons/pi";
import { formatShortAgo } from "shared/dates";
import { parseAnchor } from "shared/enterprise";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import CommentComposer from "@/components/Comments/CommentComposer";
import {
  MarkdownValue,
  PanelEditButton,
} from "@/components/DetailsPanelFields";
import LoadingSpinner from "@/components/LoadingSpinner";
import ReviewCommentPopover from "@/components/Reviews/ReviewCommentPopover";
import { useRefreshNotifications } from "@/components/Notifications/useRefreshNotifications";
import type {
  ReviewEngine,
  ReviewRequestView,
} from "@/components/Notifications/types";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
import Button from "@/ui/Button";
import SegmentedControl from "@/ui/SegmentedControl";
import { useDiffFormat } from "@/components/Reviews/Feature/RevisionDiffUtils";
import Callout from "@/ui/Callout";
import { TextField } from "@/ui/TextField";
import {
  DropdownMenu,
  DropdownMenuItem,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
import { revealWhenDrawn } from "./highlight";
import ReviewChanges, {
  CodeChangeSections,
  ReviewChangesCopyAs,
} from "./ReviewChanges";
import { RevisionAbout, RevisionDetails } from "./ReviewRail";
import { FeatureChangeSections } from "./ChangeCards";
import { AskReviewers, canAskReviewers } from "./ReviewerList";
import { canRequestReviewNow } from "./reviewerAsks";
import ReviewScroll, {
  type ReviewPopover,
  type RibbonTools,
} from "./ReviewScroll";
import { useReviewHistory } from "./useReviewActivity";
import { reviewEndpoints, type ReviewEndpoints } from "./useReviewTarget";
import { entityNoun, reviewApiPath, reviewVersions } from "./utils";

// The host page's details column pads its right side by this much; the rail
// runs through it to the window's edge, as the page's own panel does.
const COLUMN_END = "var(--column-end)";

const ACTIVE = ["draft", "pending-review", "approved", "changes-requested"];
const IN_REVIEW = ["pending-review", "approved", "changes-requested"];

// Beside the title, centred on its line.
const titleInline = {
  verticalAlign: "top",
  height: "var(--heading-line-height-6)",
  lineHeight: 0,
} as const;

// The revision's description, edited in place, under its title.
// Below 768px, as the revision picker gets its own row, the icon alone.
function DiffFormatLabel({ icon, text }: { icon: ReactNode; text: string }) {
  return (
    <>
      <Flex as="span" display={{ initial: "inline-flex", sm: "none" }}>
        {icon}
      </Flex>
      <Box as="span" display={{ initial: "none", sm: "inline" }}>
        {text}
      </Box>
    </>
  );
}

function RevisionDescription({
  view,
  endpoints,
  refresh,
}: {
  view: ReviewRequestView;
  endpoints: ReviewEndpoints;
  refresh: () => Promise<void>;
}) {
  const { apiCall } = useAuth();
  const [editing, setEditing] = useState(false);
  const canEdit =
    view.permissions.canEditDescription && ACTIVE.includes(view.status);
  // Open only while it can still save: a draft published meanwhile closes it.
  if (editing && canEdit) {
    return (
      <Box mt="3" style={{ maxWidth: 640 }}>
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
      </Box>
    );
  }
  if (!view.description) {
    return canEdit ? (
      <Box mt="2">
        <Link onClick={() => setEditing(true)}>Add description</Link>
      </Box>
    ) : null;
  }
  return (
    <Flex mt="2" align="start" gap="2" style={{ maxWidth: 640 }}>
      <MarkdownValue markdown={view.description} />
      {canEdit && (
        <PanelEditButton
          label="Edit description"
          onClick={() => setEditing(true)}
        />
      )}
    </Flex>
  );
}

export type ReviewMenuAction = {
  label: string;
  onSelect: () => void;
  color?: "red";
  // Shown, greyed out, with why.
  disabledReason?: string;
};

type HostProps = {
  // Where the rail sticks: under the host page's own fixed header and tabs.
  stickyTop?: number;
  // The host's own revision tools (compare, revert), in the More menu.
  menuActions?: ReviewMenuAction[];
  // Why the host page refuses to publish (e.g. a locked Config).
  publishBlockedReason?: string;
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
    await Promise.all([mutate(), refreshNotifications(), onChange?.()]);
  };
  if (error) {
    return (
      <Box p="5">
        <Callout status="error">{error.message}</Callout>
      </Box>
    );
  }
  if (!data) return <LoadingSpinner />;
  return (
    <ReviewContent
      key={`${engine}:${refKey}`}
      view={data.review}
      engine={engine}
      refKey={refKey}
      endpoints={reviewEndpoints(engine, refKey)}
      refresh={refresh}
      {...host}
    />
  );
}

function ReviewContent({
  view,
  engine,
  refKey,
  endpoints,
  refresh,
  stickyTop,
  menuActions = [],
  publishBlockedReason,
}: {
  view: ReviewRequestView;
  engine: ReviewEngine;
  refKey: string;
  endpoints: ReviewEndpoints;
  refresh: () => Promise<void>;
} & HostProps) {
  const router = useRouter();
  const { apiCall } = useAuth();
  const { userId, teams } = useUser();
  const history = useReviewHistory(view);

  const [editingTitle, setEditingTitle] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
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

  const noun = entityNoun(
    view.parent?.type ?? (engine === "feature" ? "feature" : undefined),
  );
  // Untitled, it would repeat the entity's name the page already heads with.
  const title =
    view.title ||
    (view.versions.draft !== null
      ? `Revision ${view.versions.draft}`
      : view.name);
  const active = ACTIVE.includes(view.status);
  const changesFrom = reviewVersions(view);

  const p = view.permissions;
  const myVerdict =
    IN_REVIEW.includes(view.status) &&
    view.verdicts.some((v) => v.userId === userId && !v.stale);
  const canRecall = p.canRecall && IN_REVIEW.includes(view.status);
  const canDiscard = p.canDiscard && active;
  const canReopen = p.canReopen && view.status === "discarded";
  // Review leads for whoever it's asked of, by name or through a team; for
  // everyone else it's secondary.
  const myTeams = new Set(
    (teams ?? [])
      .filter((t) => !!t.members?.some((m) => m.id === userId))
      .map((t) => t.id),
  );
  const reviewAskedOfMe = view.reviewers.some(
    (r) =>
      r.state === "awaiting" &&
      (r.type === "user" ? r.userId === userId : myTeams.has(r.teamId)),
  );
  const lastActivity = [
    view.opened,
    ...view.comments.map((c) => c.dateCreated),
    ...history.events.map((e) => e.date),
  ]
    .filter((d): d is string => !!d)
    .sort((a, b) => new Date(b).getTime() - new Date(a).getTime())
    .at(0);

  const post = (url: string, body?: string) => async () => {
    setActionError(null);
    try {
      await apiCall(url, { method: "POST", ...(body ? { body } : {}) });
      await refresh();
    } catch (e) {
      setActionError((e as Error).message);
    }
  };

  const saveTitle = async () => {
    const next = (editingTitle ?? "").trim();
    setEditingTitle(null);
    if (!next || next === title) return;
    await apiCall(endpoints.title.url, {
      method: endpoints.title.method,
      body: endpoints.title.body(next),
    });
    await refresh();
  };

  const menuItem = (a: ReviewMenuAction) => (
    <DropdownMenuItem
      key={a.label}
      color={a.color}
      disabled={!!a.disabledReason}
      tooltip={a.disabledReason}
      onClick={a.onSelect}
    >
      {a.label}
    </DropdownMenuItem>
  );
  const hasMenu =
    canRecall || myVerdict || canDiscard || canReopen || menuActions.length > 0;

  const titleBlock =
    editingTitle !== null ? (
      <Box style={{ maxWidth: 480 }}>
        <TextField
          autoFocus
          size="lg"
          value={editingTitle}
          onChange={(e) => setEditingTitle(e.target.value)}
          onBlur={saveTitle}
          onKeyDown={(e) => {
            if (e.key === "Enter") saveTitle();
            if (e.key === "Escape") setEditingTitle(null);
          }}
        />
      </Box>
    ) : (
      <Heading
        as="h2"
        size="xl"
        weight="medium"
        color="text-high"
        overflowWrap="anywhere"
      >
        {title}
        {p.canEditTitle && active && (
          <>
            {/* Keeps the pencil on the title's last line. */}
            {"⁠"}
            <Flex
              as="span"
              display="inline-flex"
              align="center"
              style={titleInline}
            >
              <IconButton
                variant="ghost"
                color="violet"
                radius="full"
                size="1"
                ml="2"
                aria-label="Edit title"
                onClick={() => setEditingTitle(title)}
              >
                <PiPencilSimple size={16} />
              </IconButton>
            </Flex>
          </>
        )}
      </Heading>
    );

  const canReview =
    IN_REVIEW.includes(view.status) &&
    view.author?.id !== userId &&
    (p.canRequestChanges || p.canComment);
  const reviewPopover: ReviewPopover = (trigger, opts) => (
    <ReviewCommentPopover
      submitUrl={endpoints.submitUrl}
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
      onSuccess={() => refresh()}
      decisionOnOpen={opts?.decisionOnOpen}
      side={opts?.side}
      trigger={trigger}
    />
  );

  // The next step for this viewer, one click from anywhere in the review: it
  // lands on the publish controls, the bypass already chosen when it's one.
  const publishable =
    ["draft", "pending-review", "approved", "changes-requested"].includes(
      view.status,
    ) && view.permissions.canPublish;
  const reviewMet = !view.publish.requiresReview || view.publish.satisfied;
  const [diffFormat, setDiffFormat] = useDiffFormat();
  const quickAction = ({ startPublish, publishPopover }: RibbonTools) => {
    if (publishable && reviewMet)
      return publishPopover(
        <Button icon={<PiCaretDown />} iconPosition="right">
          Publish
        </Button>,
        false,
      );
    if (canRequestReviewNow(view))
      return (
        <Button
          onClick={post(
            endpoints.requestReview.url,
            endpoints.requestReview.body(view.description),
          )}
        >
          Request review
        </Button>
      );
    if (view.status === "draft" && view.permissions.canRequestReview)
      return (
        <Button onClick={() => startPublish(false)}>Request review</Button>
      );
    if (publishable && view.permissions.canBypassApproval)
      return publishPopover(
        <Button variant="outline" icon={<PiCaretDown />} iconPosition="right">
          Publish
        </Button>,
        true,
      );
    return null;
  };

  // The revision picker above already states the revision's status.
  const ribbonActions = (tools: RibbonTools) => (
    <>
      <Box mr="auto">
        <SegmentedControl
          aria-label="Show changes as"
          value={diffFormat === "formatted" ? "formatted" : "json"}
          setValue={setDiffFormat}
          options={[
            {
              value: "formatted",
              ariaLabel: "Changes",
              label: <DiffFormatLabel icon={<PiCards />} text="Changes" />,
            },
            {
              value: "json",
              ariaLabel: "Raw diff",
              label: <DiffFormatLabel icon={<PiGitDiff />} text="Raw diff" />,
            },
          ]}
        />
      </Box>
      {canAskReviewers(view) && (
        <AskReviewers
          view={view}
          mutate={refresh}
          trigger={
            <Button variant="ghost" icon={<PiUserPlus />}>
              Ask for review
            </Button>
          }
        />
      )}
      {canReview &&
        reviewPopover(
          <Button
            variant={reviewAskedOfMe ? "solid" : "outline"}
            icon={<PiCaretDown />}
            iconPosition="right"
          >
            Review
          </Button>,
        )}
      {quickAction(tools)}
      {hasMenu && (
        <DropdownMenu
          menuPlacement="end"
          trigger={
            // The bar's full gap from the button before it, not the ghost
            // button's pull into it.
            <MoreMenuTrigger label="Review actions" style={{ marginLeft: 0 }} />
          }
        >
          {menuActions.filter((a) => a.color !== "red").map(menuItem)}
          {canRecall && (
            <DropdownMenuItem onClick={post(`${endpoints.base}/recall-review`)}>
              Return to draft state
            </DropdownMenuItem>
          )}
          {myVerdict && (
            <DropdownMenuItem onClick={post(`${endpoints.base}/undo-review`)}>
              Retract review
            </DropdownMenuItem>
          )}
          {canReopen && (
            <DropdownMenuItem onClick={post(`${endpoints.base}/reopen`)}>
              Reopen as draft
            </DropdownMenuItem>
          )}
          {menuActions.filter((a) => a.color === "red").map(menuItem)}
          {canDiscard && (
            <DropdownMenuItem
              color="red"
              confirmation={{
                confirmationTitle: "Discard Draft?",
                getConfirmationContent: async () =>
                  "This closes the request without publishing it. You can reopen it as a draft later.",
                cta: "Discard",
                ctaColor: "red",
                submit: post(
                  endpoints.discard,
                  engine === "generic" ? "{}" : undefined,
                ),
              }}
            >
              Discard draft
            </DropdownMenuItem>
          )}
        </DropdownMenu>
      )}
    </>
  );

  return (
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
        copyAs={
          diffFormat !== "formatted" ? (
            <ReviewChangesCopyAs
              view={view}
              entityName={view.parent?.name || view.name}
              entityNoun={noun}
              size="sm"
              variant="ghost"
            />
          ) : null
        }
        ribbonActions={ribbonActions}
        reviewPopover={reviewPopover}
        canReview={canReview}
        publishBlockedReason={publishBlockedReason}
        linkedComment={linkedComment}
        details={(people) => <RevisionDetails view={view} people={people} />}
        about={<RevisionAbout view={view} title={title} />}
        heading={
          <Box mb="4">
            {titleBlock}
            <RevisionDescription
              view={view}
              endpoints={endpoints}
              refresh={refresh}
            />
            {(view.versions.base ?? 0) > 0 && view.versions.draft !== null && (
              <Text as="div" size="sm" color="text-low" mt="2">
                Changes {changesFrom.before} → {changesFrom.after}
                {lastActivity &&
                  ` · updated ${formatShortAgo(new Date(lastActivity))}`}
              </Text>
            )}
          </Box>
        }
        notices={
          <>
            {actionError && (
              <Callout status="error" size="sm" mb="3">
                {actionError}
              </Callout>
            )}
            {view.divergence && (
              <Callout
                status="warning"
                size="sm"
                mb="3"
                icon={<PiGitMergeBold />}
              >
                Live changed after this draft was created. The summary shows how
                to bring it up to date.
              </Callout>
            )}
          </>
        }
        changes={(onComment) =>
          diffFormat !== "formatted" ? (
            <CodeChangeSections
              view={view}
              onComment={view.permissions.canComment ? onComment : undefined}
            />
          ) : view.engine === "feature" ? (
            <FeatureChangeSections
              ctx={{
                view,
                onComment: view.permissions.canComment ? onComment : undefined,
              }}
            />
          ) : (
            <ReviewChanges
              view={view}
              entityName={view.parent?.name || view.name}
              entityNoun={noun}
              anchor={anchor}
              onComment={onComment}
            />
          )
        }
      />
    </Box>
  );
}
