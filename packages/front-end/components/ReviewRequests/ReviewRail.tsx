import { ReactNode, useEffect, useRef, useState } from "react";
import { PiTrash } from "react-icons/pi";
import { Box, Flex } from "@radix-ui/themes";
import { formatShortAgo } from "shared/dates";
import Markdown from "@/components/Markdown/Markdown";
import CommentComposer from "@/components/Comments/CommentComposer";
import UserAvatar from "@/components/Avatar/UserAvatar";
import type {
  ReviewComment,
  ReviewRequestView,
} from "@/components/Notifications/types";
import { PanelSection } from "@/components/DetailsPanel";
import Metadata from "@/ui/Metadata";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Avatar from "@/ui/Avatar";
import Badge from "@/ui/Badge";
import {
  DropdownMenu,
  DropdownMenuItem,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
import { ReviewerRow } from "./ReviewerList";
import { ReviewStateBadge } from "./ReviewStateBadge";
import { RULE_TYPE_LABEL } from "./RuleCards";
import { ruleFieldLabel } from "./ChangeCards";
import { commentDomId } from "./highlight";
import styles from "./ReviewRail.module.scss";
import { retractLabel } from "./RetractVerdictMenu";
import { anchorFieldLabel, isVerdictLine, type ThreadItem } from "./utils";
import { ReactionPicker, ReactionRow, type Reacting } from "./Reactions";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Metadata
      size="sm"
      noWrapLabel
      label={label}
      value={
        <Text as="div" size="sm" color="text-high">
          <Flex align="center" gap="2" wrap="wrap">
            {children}
          </Flex>
        </Text>
      }
    />
  );
}

// The revision in brief, atop the outline: its name on one line, then who
// wrote it.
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

// Who else wrote it, besides its author, as main's revision facts name them.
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

// Which versions it compares, when it isn't the first, then where it lands.
export function RevisionDetails({
  view,
  changes = null,
}: {
  view: ReviewRequestView;
  changes?: string | null;
}) {
  if (!changes && !view.project && !view.environments.length) return null;
  return (
    <Flex direction="column" gap="2" mt="2">
      {changes && <Field label="Changes">{changes}</Field>}
      {view.project && <Field label="Project">{view.project.name}</Field>}
      {view.environments.length > 0 && (
        <Field label="Environments">
          <Flex gap="1" wrap="wrap">
            {view.environments.map((env) => (
              <Badge key={env} label={env} color="gray" size="xs" />
            ))}
          </Flex>
        </Field>
      )}
    </Flex>
  );
}

const DECISION_STATE = {
  comment: null,
  approve: "approved",
  "request-changes": "changes",
} as const;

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
  c: ReviewComment,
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

function CommentHeader({
  comment: c,
  reply = false,
  withdrawn = false,
  superseded = false,
  stateless = false,
  actions,
  aside,
}: {
  comment: ReviewComment;
  reply?: boolean;
  withdrawn?: boolean;
  superseded?: boolean;
  // Its verdict is shown above it, with what can be done about it.
  stateless?: boolean;
  actions?: ReactNode;
  // At the line's end, after the actions: e.g. its verdict.
  aside?: ReactNode;
}) {
  const state = stateless ? null : DECISION_STATE[c.decision];
  const ago = formatShortAgo(new Date(c.dateCreated));
  return (
    <Flex align="center" gap="2" style={{ minHeight: 28 }}>
      <Flex align="center" gap="2" flexGrow="1" minWidth="0">
        <Text size="sm" weight="semibold" color="text-high" truncate>
          {c.author?.name || "Unknown"}
        </Text>
        {state && (
          <ReviewStateBadge
            state={state}
            size="xs"
            muted={withdrawn || c.resolved || superseded}
          />
        )}
        {!stateless && withdrawn && (
          <Badge label="Retracted" color="gray" variant="solid" size="xs" />
        )}
        {!stateless && c.resolved && (
          <Badge label="Resolved" color="gray" variant="solid" size="xs" />
        )}
        {!stateless && superseded && !withdrawn && !c.resolved && (
          <Badge label="Superseded" color="gray" variant="solid" size="xs" />
        )}
        <Text size="sm" color="text-low" whiteSpace="nowrap">
          {c.decision !== "comment" || reply ? ago : `commented ${ago}`}
        </Text>
      </Flex>
      {actions && (
        <Box flexShrink="0" className={styles.actions}>
          {actions}
        </Box>
      )}
      {aside && (
        <Flex align="center" flexShrink="0">
          {aside}
        </Flex>
      )}
    </Flex>
  );
}

export type OwnComments = {
  canEdit: (c: ReviewComment) => boolean;
  canDelete: (c: ReviewComment) => boolean;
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
  superseded = false,
  own,
  reactions = [],
  reacting = null,
  aside = null,
  footer = null,
  editing,
  onEditing,
}: {
  comment: ReviewComment;
  reply?: boolean;
  withdrawn?: boolean;
  superseded?: boolean;
  own: OwnComments;
  reactions?: ReviewComment[];
  reacting?: Reacting | null;
  aside?: ReactNode;
  // Shares the reactions' row, at its end.
  footer?: ReactNode;
  editing: boolean;
  onEditing: (editing: boolean) => void;
}) {
  const canEdit = own.canEdit(c);
  const standing = own.stands(c) && !withdrawn && !superseded;
  const canRetract = standing && own.canRetract;
  // A verdict that still counts is retracted before it's deleted.
  const canDelete = own.canDelete(c) && (!standing || canRetract);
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
        withdrawn={withdrawn}
        superseded={superseded}
        stateless={!reply}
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
            initialValue={c.text}
            onCancel={() => onEditing(false)}
            onSubmit={async (text) => {
              await own.onEdit(c.id, text);
              onEditing(false);
            }}
          />
        </Box>
      ) : c.text ? (
        <Box data-comment-card="" mt="1">
          <Text as="div" size="sm">
            <Markdown>{c.text}</Markdown>
          </Text>
        </Box>
      ) : (
        c.decision !== "comment" &&
        !isVerdictLine(c) && (
          <Text as="div" size="sm" color="text-low" fontStyle="italic" mt="1">
            {c.decision === "approve" ? "Approved" : "Requested changes"} with
            no comment
          </Text>
        )
      )}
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

// A thread, in its card beside the change it's about.
export function CommentThread({
  item,
  canReply,
  onReply,
  own,
  reacting = null,
  aside = null,
  after = null,
}: {
  item: Extract<ThreadItem, { kind: "comment" }>;
  canReply: boolean;
  onReply: (parentId: string, text: string) => Promise<void>;
  own: OwnComments;
  reacting?: Reacting | null;
  // At the end of its author's line.
  aside?: ReactNode;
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
  // Near the panel's bottom an opened reply box would hide its buttons.
  const replyBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (replying) replyBox.current?.scrollIntoView({ block: "nearest" });
  }, [replying]);
  const c = item.comment;
  // A verdict takes replies even with nothing said, and a deleted comment's
  // thread stays open to them.
  const replyable =
    canReply &&
    (!!c.text || c.deleted || c.decision !== "comment") &&
    !isVerdictLine(c);
  const replyLink = (
    <Link size="sm" weight="medium" onClick={() => setReplying(true)}>
      Reply
    </Link>
  );
  // Under reactions on the thread's last comment, Reply joins their row.
  const last = item.replies.at(-1) ?? c;
  const replyBeside =
    replyable &&
    !composing &&
    !last.deleted &&
    !!item.reactions[last.id]?.length;
  const footer = (id: string) =>
    replyBeside && id === last.id ? (
      <span className={styles.threadReply}>{replyLink}</span>
    ) : null;
  return (
    <Box
      id={commentDomId(c.id)}
      className={composing ? styles.replying : undefined}
      data-thread
    >
      <Flex
        align="start"
        className={styles.comment}
        style={{ gap: AVATAR_GAP }}
      >
        <AvatarSlot>
          {c.deleted ? (
            <Avatar size="sm" variant="soft" color="gray">
              <PiTrash />
            </Avatar>
          ) : (
            <UserAvatar name={c.author?.name ?? ""} size="sm" variant="soft" />
          )}
        </AvatarSlot>
        <Box flexGrow="1" minWidth="0">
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
              superseded={item.superseded}
              own={own}
              reactions={item.reactions[c.id]}
              reacting={reacting}
              aside={aside}
              footer={footer(c.id)}
              {...editingProps(c.id)}
            />
          )}
        </Box>
      </Flex>
      {item.replies.map((r) => (
        <Box key={r.id} pt="3">
          <Flex
            align="start"
            id={commentDomId(r.id)}
            className={styles.comment}
            style={{ gap: AVATAR_GAP }}
          >
            <AvatarSlot>
              <UserAvatar
                name={r.author?.name ?? ""}
                size="sm"
                variant="soft"
              />
            </AvatarSlot>
            <Box flexGrow="1" minWidth="0">
              <CommentEntry
                comment={r}
                reply
                own={own}
                reactions={item.reactions[r.id]}
                reacting={reacting}
                footer={footer(r.id)}
                {...editingProps(r.id)}
              />
            </Box>
          </Flex>
        </Box>
      ))}
      {replying && (
        <Box pt="3" ref={replyBox}>
          <CommentComposer
            autofocus
            mentions
            compact
            cta="Reply"
            placeholder="Reply…"
            onCancel={() => setReplying(false)}
            onSubmit={async (text) => {
              await onReply(c.id, text);
              setReplying(false);
            }}
          />
        </Box>
      )}
      {/* One reply for the whole thread, at its end. */}
      {replyable && !composing && !replyBeside && (
        <Flex
          justify="end"
          align="center"
          className={styles.threadReply}
          style={{ height: 16 }}
        >
          {replyLink}
        </Flex>
      )}
      {!composing && after}
    </Box>
  );
}

const AVATAR_GAP = 6;
// A comment's header line is 28px; its 24px avatar centres on it.
const LINE_H = 28;
const AVATAR_TOP = (LINE_H - 24) / 2;

function AvatarSlot({ children }: { children: ReactNode }) {
  return (
    <Box flexShrink="0" style={{ marginTop: AVATAR_TOP, lineHeight: 0 }}>
      {children}
    </Box>
  );
}
