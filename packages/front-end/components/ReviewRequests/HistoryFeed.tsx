import { useState } from "react";
import { Box } from "@radix-ui/themes";
import clsx from "clsx";
import stringify from "json-stringify-pretty-compact";
import { PiCaretDown, PiCaretRight } from "react-icons/pi";
import { datetimeNoYear } from "shared/dates";
import type { RevisionLog } from "shared/types/feature-revision";
import type { ReviewComment } from "@/components/Notifications/types";
import UserAvatar from "@/components/Avatar/UserAvatar";
import EventUser from "@/components/Avatar/EventUser";
import { ShowCornerActions } from "@/components/Features/CornerActions";
import ValueDisplay from "@/components/Features/ValueDisplay";
import { mentionsAsText } from "@/components/Markdown/mentions";
import { rowVisual } from "@/components/Reviews/RevisionTimeline";
import Avatar from "@/ui/Avatar";
import Text from "@/ui/Text";
import styles from "./ReviewScroll.module.scss";

// What's been done to the revision, newest first, a line each.
export default function HistoryFeed({
  logs,
  comments,
  showComments,
  openComment,
}: {
  logs: RevisionLog[];
  comments: Map<string, ReviewComment>;
  // Off, only verdicts stay among the comments.
  showComments: boolean;
  // Brings a comment's thread into view, if it still has one.
  openComment: (id: string) => (() => void) | null;
}) {
  if (!logs.length) {
    return (
      <Box px="3" py="2">
        <Text size="sm" color="text-low">
          Nothing recorded yet
        </Text>
      </Box>
    );
  }
  return (
    <>
      {[...logs].reverse().map((log, i) => {
        const comment = log.id ? comments.get(log.id) : undefined;
        const key = log.id ?? `log-${i}`;
        if (comment && !showComments && comment.decision === "comment") {
          return null;
        }
        return comment ? (
          <HistoryComment
            key={key}
            comment={comment}
            open={openComment(comment.id)}
          />
        ) : (
          <HistoryEvent key={key} log={log} />
        );
      })}
    </>
  );
}

function HistoryComment({
  comment: c,
  open,
}: {
  comment: ReviewComment;
  open: (() => void) | null;
}) {
  const verdict =
    c.decision === "approve"
      ? "Approved"
      : c.decision === "request-changes"
        ? "Requested changes"
        : null;
  const said = c.deleted ? "Comment deleted" : mentionsAsText(c.text);
  return (
    <button
      type="button"
      className={clsx(styles.threadHead, !open && styles.threadHeadOpen)}
      disabled={!open}
      onClick={open ?? undefined}
    >
      <UserAvatar name={c.author?.name ?? ""} size="sm" variant="soft" />
      <span className={styles.threadAnchor}>{c.author?.name || "Unknown"}</span>
      <span className={styles.threadSnippet}>
        <span className={styles.threadSep}>–</span>
        {verdict && (
          <span className={styles.threadUnsaid}>
            {verdict}
            {said ? ": " : ""}
          </span>
        )}
        {said}
      </span>
      <span className={styles.historyTime}>
        {datetimeNoYear(c.dateCreated)}
      </span>
      <span className={styles.historyCaret} />
    </button>
  );
}

function HistoryEvent({ log }: { log: RevisionLog }) {
  const [open, setOpen] = useState(false);
  const visual = rowVisual(log.action);
  const details = visual.showAuditDetails ? payload(log.value) : null;
  const line = (
    <>
      <Avatar size="sm" variant="soft" color={visual.color}>
        {visual.icon}
      </Avatar>
      <span className={styles.threadAnchor}>
        <EventUser user={log.user} display="name" size="sm" />
      </span>
      <span className={clsx(styles.threadSnippet, styles.historyVerb)}>
        {visual.verb}
      </span>
      <span className={styles.historyTime}>
        {datetimeNoYear(log.timestamp)}
      </span>
      <span className={styles.historyCaret}>
        {details && (open ? <PiCaretDown /> : <PiCaretRight />)}
      </span>
    </>
  );
  if (!details) {
    return <div className={styles.historyLine}>{line}</div>;
  }
  return (
    <>
      <button
        type="button"
        className={styles.threadHead}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {line}
      </button>
      {open && (
        <Box className={styles.historyDetails}>
          <ShowCornerActions.Provider value={true}>
            <ValueDisplay
              value={details}
              type="json"
              showFullscreenButton
              fullscreenHeader="Details"
            />
          </ShowCornerActions.Provider>
        </Box>
      )}
    </>
  );
}

function payload(value: string): string | null {
  try {
    const parsed = JSON.parse(value);
    return parsed && Object.keys(parsed).length ? stringify(parsed) : null;
  } catch (e) {
    return value || null;
  }
}
