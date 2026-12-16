import React, { useEffect, useRef, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiChatCircle } from "react-icons/pi";
import { Popover } from "@/ui/Popover";
import BottomSheet from "@/ui/BottomSheet";
import {
  revisionStatusColor,
  revisionStatusIcon,
} from "@/components/Reviews/RevisionStatusBadge";
import Avatar from "@/ui/Avatar";
import Button from "@/ui/Button";
import type { RadixColor } from "@/ui/HelperText";
import Checkbox from "@/ui/Checkbox";
import RadioGroup from "@/ui/RadioGroup";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import RichTextEditor, { RichTextEditorHandle } from "@/ui/RichTextEditor";
import { useAuth } from "@/services/auth";
import { useRefreshNotifications } from "@/components/Notifications/useRefreshNotifications";

type ReviewDecision = "Comment" | "Requested Changes" | "Approved";

const REVIEW_DECISIONS: ReviewDecision[] = [
  "Comment",
  "Requested Changes",
  "Approved",
];

const NO_REVIEW_PERMISSION = "You don't have permission to review this draft.";

// The form's heading, for the verdict it would give.
const HEADING: Record<
  ReviewDecision,
  { title: string; color: RadixColor; icon: React.ReactElement }
> = {
  Comment: {
    title: "Submit Comment",
    color: "violet",
    icon: <PiChatCircle />,
  },
  "Requested Changes": {
    title: "Request Changes",
    color: revisionStatusColor("changes-requested"),
    icon: <>{revisionStatusIcon("changes-requested")}</>,
  },
  Approved: {
    title: "Submit Approval",
    color: revisionStatusColor("approved"),
    icon: <>{revisionStatusIcon("approved")}</>,
  },
};

// Wire-format decisions for the generic revision system
// (POST /revision/:id/review).
export type GenericReviewDecision = "comment" | "request-changes" | "approve";

const GENERIC_DECISIONS: Record<ReviewDecision, GenericReviewDecision> = {
  Comment: "comment",
  "Requested Changes": "request-changes",
  Approved: "approve",
};

type PersistedReviewDraft = { comment: string; decision: ReviewDecision };

// In-progress review drafts persist in sessionStorage (keyed by feature +
// revision) so closing the popover doesn't lose work. Cleared on submit/cancel.
function readReviewDraft(key: string): PersistedReviewDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedReviewDraft>;
    return {
      comment: typeof parsed.comment === "string" ? parsed.comment : "",
      decision:
        parsed.decision && REVIEW_DECISIONS.includes(parsed.decision)
          ? parsed.decision
          : "Comment",
    };
  } catch {
    return null;
  }
}

function clearReviewDraft(key: string): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // ignore storage failures (private mode, quota, etc.)
  }
}

interface Props {
  // Feature-revision endpoint; posts `{ comment, review }`. Either this or
  // `onSubmit` must be provided.
  submitUrl?: string;
  // Generic submission handler (e.g. the RevisionModel-backed
  // POST /revision/:id/review). Takes precedence over `submitUrl`.
  onSubmit?: (
    decision: GenericReviewDecision,
    comment: string,
  ) => Promise<void>;
  // When true, a "Publish" option appears when "Approve" is selected. If
  // `autoPublishArmed` is also true the primary CTA becomes "Approve and
  // publish"; otherwise a secondary outline button appears.
  allowPublishOnApprove?: boolean;
  // Whether the auto-publish checkbox is checked on the revision.
  autoPublishArmed?: boolean;
  // Armed publish is deferred to a date, so approving doesn't publish now — the
  // CTA names the decision instead of "Approve and publish".
  autoPublishScheduled?: boolean;
  // Whether the current reviewer can publish under their own authority. Gates
  // the non-armed "Publish" option, which publishes as the reviewer.
  // Irrelevant to armed drafts (those publish under the arming user's authority).
  canReviewerPublish?: boolean;
  // Publishing is currently blocked (merge conflict, required rebase, ramp
  // lockdown, etc.). Suppresses every "Approve and publish" affordance so a
  // reviewer isn't offered a publish that can't go through.
  publishBlocked?: boolean;
  // When true, publish CTAs use a trailing arrow to signal a follow-on step
  // (e.g. the pre-launch checklist before the final publish).
  publishHasMoreSteps?: boolean;
  // The host's publish controls are a step of their own: a checkbox under
  // Approve goes on to them, in place of the publish button.
  publishIsNextStep?: boolean;
  // Shown with the publish option, e.g. what publishing leaves out.
  publishNote?: React.ReactNode;
  trigger: React.ReactNode | ((state: { open: boolean }) => React.ReactNode);
  /** Prevents self-approval when blockSelfApproval is set. */
  isBlockedContributor?: boolean;
  // What the endpoint accepts from this viewer, one choice at a time.
  canComment?: boolean;
  canRequestChanges?: boolean;
  canApprove?: boolean;
  // sessionStorage key for persisting the in-progress draft (comment +
  // decision). When omitted, the draft isn't persisted across popover closes.
  storageKey?: string;
  // Called after a successful submit-review. `publish` is true when the user
  // chose "Approve and publish" so the parent can proceed with its publish flow.
  onSuccess: (opts?: { publish?: boolean }) => void;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  // Opening selects this verdict, for a trigger that names one.
  decisionOnOpen?: "approve" | "request-changes";
  // On a phone: a bottom sheet rather than a popover.
  sheet?: boolean;
}

export default function ReviewCommentPopover({
  submitUrl,
  onSubmit,
  allowPublishOnApprove = false,
  autoPublishArmed = false,
  autoPublishScheduled = false,
  canReviewerPublish = false,
  publishBlocked = false,
  publishHasMoreSteps = false,
  publishIsNextStep = false,
  publishNote = null,
  trigger,
  isBlockedContributor = false,
  canComment = true,
  canRequestChanges = true,
  canApprove = true,
  onSuccess,
  side = "bottom",
  align = "end",
  storageKey,
  decisionOnOpen,
  sheet = false,
}: Props) {
  const { apiCall } = useAuth();
  const refreshNotifications = useRefreshNotifications();
  const [open, setOpen] = useState(false);
  const editorRef = useRef<RichTextEditorHandle>(null);
  const allowed: Record<ReviewDecision, boolean> = {
    Comment: canComment,
    "Requested Changes": canRequestChanges,
    Approved: canApprove && !isBlockedContributor,
  };
  const firstAllowed = REVIEW_DECISIONS.find((d) => allowed[d]) ?? "Comment";
  const [comment, setComment] = useState<string>(
    () => (storageKey ? readReviewDraft(storageKey)?.comment : "") ?? "",
  );
  const [decision, setDecision] = useState<ReviewDecision>(() => {
    const saved = storageKey ? readReviewDraft(storageKey)?.decision : null;
    // A draft saved before this viewer's rights changed.
    return saved && allowed[saved] ? saved : firstAllowed;
  });
  const [publishAfter, setPublishAfter] = useState(false);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Persist the in-progress draft as it changes. An empty/default draft is
  // removed so we don't leave stale keys around.
  useEffect(() => {
    if (!storageKey || typeof window === "undefined") return;
    try {
      if (comment.trim().length === 0 && decision === "Comment") {
        window.sessionStorage.removeItem(storageKey);
      } else {
        window.sessionStorage.setItem(
          storageKey,
          JSON.stringify({ comment, decision }),
        );
      }
    } catch {
      // ignore storage failures (private mode, quota, etc.)
    }
  }, [comment, decision, storageKey]);

  // Reset everything and drop the persisted draft (submit / cancel).
  const clearDraft = () => {
    setComment("");
    setDecision(firstAllowed);
    setError(null);
    if (storageKey) clearReviewDraft(storageKey);
  };

  // Verdicts (Approve / Request changes) may stand alone, but a plain
  // "Comment" decision with no text would create an empty log entry.
  const canSubmit =
    !uploading &&
    allowed[decision] &&
    (decision !== "Comment" || comment.trim().length > 0);

  const isApproval = decision === "Approved";
  // A future-dated schedule fires later, so approving it isn't an immediate publish.
  const willPublish =
    isApproval &&
    autoPublishArmed &&
    !autoPublishScheduled &&
    allowPublishOnApprove &&
    !publishBlocked;
  // Non-armed publish-on-approve runs under the reviewer's own authority, so
  // only offer it when they can actually publish — otherwise the approval lands
  // but the follow-on publish is rejected by the backend. Also suppressed when
  // publishing is blocked (conflicts, required rebase, etc.).
  const showPublishOption =
    isApproval &&
    !autoPublishArmed &&
    (allowPublishOnApprove || publishIsNextStep) &&
    canReviewerPublish &&
    !publishBlocked;

  const publishCtaLabel = publishHasMoreSteps
    ? "Approve and publish…"
    : "Approve and publish";

  const doSubmit = async (publish: boolean) => {
    setLoading(true);
    setError(null);
    try {
      if (onSubmit) {
        await onSubmit(GENERIC_DECISIONS[decision], comment);
      } else if (submitUrl) {
        await apiCall(submitUrl, {
          method: "POST",
          body: JSON.stringify({ comment, review: decision }),
        });
      }
      clearDraft();
      setOpen(false);
      void refreshNotifications();
      onSuccess({ publish });
    } catch (e) {
      setError((e as Error).message || "Something went wrong");
    } finally {
      setLoading(false);
    }
  };

  const cancelButton = (
    <Button
      variant="ghost"
      onClick={() => {
        clearDraft();
        setOpen(false);
      }}
    >
      Cancel
    </Button>
  );
  const publishButton = showPublishOption && !publishIsNextStep && (
    <Button
      variant="outline"
      onClick={() => doSubmit(true)}
      loading={loading}
      disabled={!canSubmit}
    >
      {publishCtaLabel}
    </Button>
  );
  const submitButton = (
    <Button
      onClick={() =>
        doSubmit(
          willPublish ||
            (showPublishOption && publishIsNextStep && publishAfter),
        )
      }
      loading={loading}
      disabled={!canSubmit}
    >
      {willPublish ? publishCtaLabel : "Submit"}
    </Button>
  );

  const publishCheckbox = showPublishOption && publishIsNextStep && (
    <Checkbox
      label="Publish after approval"
      align="center"
      weight="medium"
      value={publishAfter}
      setValue={setPublishAfter}
    />
  );
  const { title, color, icon } = HEADING[decision];
  const heading = (
    <Flex align="center" gap="2">
      <Avatar size="sm" variant="solid" color={color}>
        {icon}
      </Avatar>
      <Heading as="h5" size="sm" mb="0">
        {title}
      </Heading>
    </Flex>
  );

  const content = (
    <Box>
      {sheet ? (
        // Actions in the header: away from the bar's button that opened the
        // sheet, and above the keyboard. Out of room, they wrap under it.
        <Flex align="center" gap="3" mb="3" wrap="wrap">
          <Box flexGrow="1">{heading}</Box>
          <Flex gap="2" ml="auto">
            {cancelButton}
            {publishButton}
            {submitButton}
          </Flex>
          {publishCheckbox && <Box width="100%">{publishCheckbox}</Box>}
        </Flex>
      ) : (
        <Box mb="3">{heading}</Box>
      )}

      <RichTextEditor
        ref={editorRef}
        value={comment}
        onChange={setComment}
        placeholder="Leave a comment…"
        height="md"
        autoGrow
        maxHeight="xl"
        simpleToolbar
        collapsibleToolbar
        onUploadingChange={setUploading}
        mentions
      />

      <Box mt="5">
        <RadioGroup
          gap="2"
          value={decision}
          setValue={(val: ReviewDecision) => setDecision(val)}
          options={[
            {
              value: "Comment",
              label: "Comment",
              description: canComment
                ? undefined
                : "You don't have permission to comment on this draft.",
              disabled: !canComment,
            },
            {
              value: "Requested Changes",
              label: "Request changes",
              description: canRequestChanges ? undefined : NO_REVIEW_PERMISSION,
              disabled: !canRequestChanges,
            },
            {
              value: "Approved",
              label: "Approve",
              description: isBlockedContributor
                ? "You contributed to this draft and cannot approve it."
                : canApprove
                  ? undefined
                  : NO_REVIEW_PERMISSION,
              disabled: !allowed.Approved,
            },
          ]}
        />
      </Box>

      {error && (
        <HelperText status="error" mt="2">
          {error}
        </HelperText>
      )}

      {showPublishOption && publishNote ? (
        <HelperText status="info" size="sm" mt="3">
          {publishNote}
        </HelperText>
      ) : null}

      {!sheet && (
        <Flex gap="3" mt="5" align="center" justify="between">
          {publishCheckbox}
          <Flex gap="2" ml="auto">
            {cancelButton}
            {publishButton}
            {submitButton}
          </Flex>
        </Flex>
      )}
    </Box>
  );

  const resolvedTrigger =
    typeof trigger === "function" ? trigger({ open }) : trigger;

  const onOpenChange = (o: boolean) => {
    // Closing keeps the in-progress draft (persisted in sessionStorage); only
    // clear the transient error.
    if (!o) setError(null);
    if (o) setPublishAfter(false);
    // Every way into this review shares one draft; take up where the last
    // one left it, not where this one was when the page loaded.
    if (o && storageKey) {
      const saved = readReviewDraft(storageKey);
      setComment(saved?.comment ?? "");
      setDecision(
        saved && allowed[saved.decision] ? saved.decision : firstAllowed,
      );
    }
    if (o && decisionOnOpen) {
      const preset =
        decisionOnOpen === "approve" ? "Approved" : "Requested Changes";
      if (allowed[preset]) setDecision(preset);
    }
    setOpen(o);
  };

  // Into the text, not a formatting button (whose tooltip would open). Once
  // placed: focused where it's first drawn, it scrolls the page.
  const focusEditor = (e: Event) => {
    e.preventDefault();
    requestAnimationFrame(() =>
      requestAnimationFrame(() => editorRef.current?.focus()),
    );
  };

  if (sheet) {
    return (
      <BottomSheet
        open={open}
        onOpenChange={onOpenChange}
        title={title}
        trigger={resolvedTrigger}
      >
        {content}
      </BottomSheet>
    );
  }

  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      trigger={resolvedTrigger}
      content={content}
      side={side}
      align={align}
      showArrow={false}
      onOpenAutoFocus={focusEditor}
      contentStyle={{ padding: 16, width: 560, maxWidth: "calc(100vw - 32px)" }}
    />
  );
}
