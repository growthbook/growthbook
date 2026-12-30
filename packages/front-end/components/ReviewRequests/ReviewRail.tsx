import { ReactNode, TransitionEvent, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import type { FeatureRule } from "shared/types/feature";
import CommentComposer from "@/components/Comments/CommentComposer";
import type {
  ReviewComment,
  ReviewRequestView,
} from "@/components/Notifications/types";
import { PanelSection } from "@/components/DetailsPanel";
import { TOUCH_PHONE_QUERY } from "@/components/Layout/constants";
import { prefersReducedMotion } from "@/components/Layout/dom";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import useMediaQuery from "@/hooks/useMediaQuery";
import Collapse from "@/ui/Collapse";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import {
  DropdownMenu,
  DropdownMenuItem,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
import { ReviewerRow } from "./ReviewerList";
import { ruleFieldLabel } from "./ChangeCards";
import { commentDomId } from "./highlight";
import CommentContext from "./CommentContext";
import { CommentBody, CommentHeader, CommentLine } from "./CommentParts";
import styles from "./ReviewRail.module.scss";
import { retractLabel } from "./RetractVerdictMenu";
import {
  anchorFieldLabel,
  commentLink,
  isVerdictLine,
  type CommentItem,
} from "./utils";
import { ReactionPicker, ReactionRow, type Reacting } from "./Reactions";

export function RevisionAbout({
  view,
  title,
}: {
  view: ReviewRequestView;
  title: string;
}) {
  const authors = [
    ...(view.author ? [{ key: "author", name: view.author.name }] : []),
    ...view.contributors.map((c) => ({ key: c.id, name: c.name })),
  ];
  return (
    <Flex direction="column" gap="3">
      <Text as="div" size="md" weight="medium" color="text-high" truncate>
        {title}
      </Text>
      {authors.length > 0 && (
        <PanelSection title={authors.length > 1 ? "Authors" : "Author"} dense>
          {authors.map((a) => (
            <ReviewerRow key={a.key} name={a.name} />
          ))}
        </PanelSection>
      )}
    </Flex>
  );
}

export function RevisionCoAuthors({ view }: { view: ReviewRequestView }) {
  if (!view.contributors.length) return null;
  return (
    <PanelSection
      title={view.contributors.length > 1 ? "Co-authors" : "Co-author"}
      dense
    >
      {view.contributors.map((c) => (
        <ReviewerRow key={c.id} name={c.name} />
      ))}
    </PanelSection>
  );
}

const RULE_TYPE_LABEL: Record<FeatureRule["type"], string> = {
  force: "Force rule",
  rollout: "Percentage rollout",
  experiment: "Experiment",
  "experiment-ref": "Experiment",
  "contextual-bandit-ref": "Contextual Bandit",
  "safe-rollout": "Safe rollout",
};

function ruleDescription(
  changes: ReviewRequestView["changes"],
  ruleId: string,
): string | null {
  const change = changes.rules.find((r) => r.ruleId === ruleId);
  const rule: unknown = change?.after ?? change?.before;
  if (!rule || typeof rule !== "object" || !("description" in rule)) {
    return null;
  }
  const { description } = rule;
  return typeof description === "string" && description.trim()
    ? description.trim()
    : null;
}

export function anchorLabel(
  c: Pick<ReviewComment, "anchor" | "anchorMissing">,
  changes: ReviewRequestView["changes"],
): string | null {
  const anchor = c.anchor;
  if (!anchor || anchor.type === "comment") return null;
  if (anchor.type === "field" || anchor.type === "path") {
    return anchorFieldLabel(anchor);
  }
  // A rule's environment is where it was opened, not what it's about.
  if (c.anchorMissing) return "Removed rule";
  let title = ruleDescription(changes, anchor.ruleId);
  if (!title) {
    const change = changes.rules.find((r) => r.ruleId === anchor.ruleId);
    const rule: unknown = change?.after ?? change?.before;
    const type =
      rule && typeof rule === "object" && "type" in rule ? rule.type : null;
    title =
      Object.entries(RULE_TYPE_LABEL).find(([k]) => k === type)?.[1] ?? "Rule";
  }
  return anchor.field ? `${title} · ${ruleFieldLabel(anchor.field)}` : title;
}

export type OwnComments = {
  // Yours to edit or delete.
  isMine: (c: ReviewComment) => boolean;
  onEdit: (id: string, text: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  // Your own open change requests: marking one resolved.
  canResolve: (c: ReviewComment) => boolean;
  onResolve: (id: string) => Promise<void>;
  // Your own verdict that may still count, before its thread says otherwise.
  stands: (c: ReviewComment) => boolean;
  // Taking back a verdict that still stands.
  canRetract: boolean;
  onRetract: () => Promise<void>;
};

function CommentEntry({
  comment: c,
  reply = false,
  withdrawn = false,
  readOnly = false,
  superseded = false,
  own,
  reactions = [],
  reacting = null,
  aside = null,
  footer = null,
  about = null,
  editing,
  onEditing,
}: {
  comment: ReviewComment;
  reply?: boolean;
  withdrawn?: boolean;
  readOnly?: boolean;
  superseded?: boolean;
  own: OwnComments;
  reactions?: ReviewComment[];
  reacting?: Reacting | null;
  aside?: ReactNode;
  // Shares the reactions' row, at its end.
  footer?: ReactNode;
  // Beside its editor on a phone, which covers the thread.
  about?: ReactNode;
  editing: boolean;
  onEditing: (editing: boolean) => void;
}) {
  const mine = own.isMine(c);
  const canEdit = mine && !readOnly;
  const standing = own.stands(c) && !withdrawn && !superseded;
  const canRetract = standing && own.canRetract;
  // A verdict that still counts is retracted before it's deleted.
  const canDelete = mine && (!standing || canRetract);
  const noun =
    c.decision === "approve"
      ? "approval"
      : c.decision === "request-changes"
        ? "change request"
        : "comment";
  // Something said, or a verdict, takes a reaction; a retraction doesn't.
  const canReact =
    !!reacting &&
    (!!c.text || c.decision !== "comment") &&
    !isVerdictLine(c) &&
    !withdrawn;
  const react = (char: string) => {
    if (!reacting) return;
    const mine = reactions.find(
      (r) => r.text === char && r.author?.id === reacting.userId,
    );
    if (!mine) void reacting.onAdd(c.id, char);
  };
  return (
    <>
      <CommentHeader
        comment={c}
        reply={reply}
        aside={aside}
        actions={
          !editing &&
          ((canReact && !reactions.length) ||
            canEdit ||
            canDelete ||
            canRetract) ? (
            <Flex align="center" gap="1">
              {/* Once it has reactions, adding one is at their end. */}
              {canReact && !reactions.length && (
                <ReactionPicker onPick={react} />
              )}
              {(canEdit || canDelete || canRetract) && (
                <DropdownMenu
                  trigger={
                    <MoreMenuTrigger
                      label="Comment actions"
                      size="sm"
                      style={{ margin: 0 }}
                    />
                  }
                  variant="soft"
                  menuPlacement="end"
                >
                  {canEdit && (
                    <DropdownMenuItem onClick={() => onEditing(true)}>
                      Edit
                    </DropdownMenuItem>
                  )}
                  {canRetract && (
                    <DropdownMenuItem
                      keepOpenWhileLoading
                      onClick={own.onRetract}
                    >
                      {retractLabel(c.decision === "approve")}
                    </DropdownMenuItem>
                  )}
                  {canDelete && (
                    <DropdownMenuItem
                      color="red"
                      confirmation={{
                        confirmationTitle: `Delete ${noun}`,
                        cta: "Delete",
                        getConfirmationContent: standing
                          ? async () => `This also retracts your ${noun}`
                          : undefined,
                        submit: async () => {
                          if (standing) await own.onRetract();
                          await own.onDelete(c.id);
                        },
                      }}
                    >
                      Delete
                    </DropdownMenuItem>
                  )}
                </DropdownMenu>
              )}
            </Flex>
          ) : null
        }
      />
      {editing ? (
        <Box mt="1">
          <CommentComposer
            autofocus
            mentions
            compact
            cta="Save"
            phoneSheet={{
              title: "Edit Comment",
              about,
              draftKey: `edit:${c.id}`,
            }}
            initialValue={c.text}
            onCancel={() => onEditing(false)}
            onSubmit={async (text) => {
              await own.onEdit(c.id, text);
              onEditing(false);
            }}
          />
        </Box>
      ) : c.text || (c.decision !== "comment" && !isVerdictLine(c)) ? (
        <Box data-comment-card="" mt="1">
          <CommentBody comment={c} />
        </Box>
      ) : null}
      {!editing && (
        <ReactionRow
          commentId={c.id}
          list={reactions}
          reacting={canReact ? reacting : null}
          onPick={react}
          end={footer}
        />
      )}
    </>
  );
}

export function CommentThread({
  item,
  label,
  canReply,
  onReply,
  own,
  reacting = null,
  aside = null,
  error = null,
  after = null,
}: {
  item: CommentItem;
  label: string | null;
  canReply: boolean;
  onReply: (parentId: string, text: string) => Promise<void>;
  own: OwnComments;
  reacting?: Reacting | null;
  // At the end of its author's line.
  aside?: ReactNode;
  // What went wrong with something done in it.
  error?: string | null;
  // Below the thread, while nothing in it is being written.
  after?: ReactNode;
}) {
  const [replying, setReplying] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const composing = replying || editingId !== null;
  const editingProps = (id: string) => ({
    editing: editingId === id,
    onEditing: (on: boolean) => setEditingId(on ? id : null),
  });
  // Each reply starts in a fresh editor.
  const [replyCount, setReplyCount] = useState(0);
  const startReply = () => {
    setReplyCount((n) => n + 1);
    setReplying(true);
  };
  const touchPhone = useMediaQuery(TOUCH_PHONE_QUERY);
  // Once it has slid open, and so has its full height.
  const revealReply = (e: TransitionEvent<HTMLDivElement>) => {
    const slide = e.currentTarget.firstElementChild;
    if (!replying || e.target !== slide) return;
    slide.scrollIntoView({
      block: "nearest",
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
  };
  const c = item.comment;
  // A verdict takes replies even with nothing said, and a deleted comment's
  // thread stays open to them.
  const replyable =
    canReply &&
    (!!c.text || c.deleted || c.decision !== "comment") &&
    !isVerdictLine(c);
  const { performCopy, copySuccess, copySupported } = useCopyToClipboard({
    timeout: 1500,
  });
  const linkable = copySupported && !c.deleted;
  const actions = (
    <Flex as="span" gap="4" align="center">
      {linkable && (
        <span className={styles.threadCopyLink}>
          <Link
            size="sm"
            weight="medium"
            onClick={() => performCopy(commentLink(c.id))}
          >
            {copySuccess ? "Link copied" : "Copy link"}
          </Link>
        </span>
      )}
      {replyable && (
        <Link size="sm" weight="medium" onClick={startReply}>
          Reply
        </Link>
      )}
    </Flex>
  );
  // Under reactions on the thread's last comment, Reply joins their row.
  const last = item.replies.at(-1) ?? c;
  const replyBeside =
    replyable && !last.deleted && !!item.reactions[last.id]?.length;
  const footer = (id: string) =>
    replyBeside && !composing && id === last.id ? actions : null;
  const replyComposer = (
    <CommentComposer
      key={replyCount}
      autofocus
      mentions
      compact
      cta="Reply"
      placeholder="Reply…"
      phoneSheet={{
        title: "Reply",
        draftKey: `reply:${c.id}`,
        about: (
          <CommentContext
            label={label}
            comments={[...new Set([c, last])].filter((r) => !r.deleted)}
          />
        ),
      }}
      onCancel={() => setReplying(false)}
      onSubmit={async (text) => {
        await onReply(c.id, text);
        setReplying(false);
      }}
    />
  );
  return (
    <Box
      id={commentDomId(c.id)}
      className={composing ? styles.replying : undefined}
      data-thread
    >
      <CommentLine comment={c}>
        {c.deleted ? (
          <Flex align="center" style={{ minHeight: 28 }}>
            <Text size="sm" color="text-low">
              Comment deleted
            </Text>
          </Flex>
        ) : (
          <CommentEntry
            comment={c}
            withdrawn={item.withdrawn}
            readOnly={item.readOnly}
            superseded={item.superseded}
            own={own}
            reactions={item.reactions[c.id]}
            reacting={reacting}
            aside={aside}
            footer={footer(c.id)}
            about={<CommentContext label={label} />}
            {...editingProps(c.id)}
          />
        )}
      </CommentLine>
      {item.replies.map((r) => (
        <Box key={r.id} pt="3">
          <CommentLine comment={r} id={commentDomId(r.id)}>
            <CommentEntry
              comment={r}
              reply
              own={own}
              reactions={item.reactions[r.id]}
              reacting={reacting}
              footer={footer(r.id)}
              about={
                <CommentContext label={label} comments={c.deleted ? [] : [c]} />
              }
              {...editingProps(r.id)}
            />
          </CommentLine>
        </Box>
      ))}
      {error && (
        <HelperText status="error" size="sm" mt="2">
          {error}
        </HelperText>
      )}
      {touchPhone ? (
        replying && replyComposer
      ) : (
        <div onTransitionEnd={revealReply} className={styles.replyBox}>
          <Collapse open={replying}>
            <Box pt="3">{replyComposer}</Box>
          </Collapse>
        </div>
      )}
      <Collapse open={!composing}>
        {/* One reply for the whole thread, at its end. */}
        {(replyable || linkable) && !replyBeside && (
          <Flex justify="end" align="center" className={styles.threadActions}>
            {actions}
          </Flex>
        )}
        {after}
      </Collapse>
    </Box>
  );
}
