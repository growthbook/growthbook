import React, { useEffect, useRef, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiChatCircle } from "react-icons/pi";
import { Popover } from "@/ui/Popover";
import BottomSheet from "@/ui/BottomSheet";
import Button from "@/ui/Button";
import Collapse from "@/ui/Collapse";
import RadioGroup from "@/ui/RadioGroup";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import RichTextEditor, { RichTextEditorHandle } from "@/ui/RichTextEditor";
import { useAuth } from "@/services/auth";
import AutoPublishFields, {
  type AutoPublishLockScope,
  type AutoPublishMode,
} from "@/components/Reviews/AutoPublishFields";
import {
  revisionStatusColor,
  revisionStatusIcon,
} from "@/components/Reviews/RevisionStatusBadge";
import { useRefreshNotifications } from "@/components/Notifications/useRefreshNotifications";
import { TOUCH_PHONE_QUERY } from "@/components/Layout/constants";
import useMediaQuery from "@/hooks/useMediaQuery";
import styles from "./ReviewCommentPopover.module.scss";

type ReviewDecision = "Comment" | "Requested Changes" | "Approved";

const REVIEW_DECISIONS: ReviewDecision[] = [
  "Comment",
  "Requested Changes",
  "Approved",
];

const NO_REVIEW_PERMISSION = "You don't have permission to review this draft.";

const TITLES: Record<ReviewDecision, string> = {
  Comment: "Submit Comment",
  "Requested Changes": "Request Changes",
  Approved: "Submit Approval",
};

function DecisionIcon({ decision }: { decision: ReviewDecision }) {
  if (decision === "Comment") {
    return <PiChatCircle className={styles.comment} aria-hidden />;
  }
  const status = decision === "Approved" ? "approved" : "changes-requested";
  return (
    <span
      className={styles.verdict}
      data-accent-color={revisionStatusColor(status)}
      aria-hidden
    >
      {revisionStatusIcon(status)}
    </span>
  );
}

// Wire-format decisions for the generic revision system
// (POST /revision/:id/review).
export type GenericReviewDecision = "comment" | "request-changes" | "approve";

const GENERIC_DECISIONS: Record<ReviewDecision, GenericReviewDecision> = {
  Comment: "comment",
  "Requested Changes": "request-changes",
  Approved: "approve",
};

// A review already given, to change here.
export type EditedReview = {
  id: string;
  decision: "approve" | "request-changes";
  text: string;
  // Saves its words; a different decision is a new review.
  onSave: (text: string) => Promise<void>;
};

const EDIT_TITLES: Record<EditedReview["decision"], string> = {
  approve: "Edit Approval",
  "request-changes": "Edit Change Request",
};

type PersistedReviewDraft = {
  comment: string;
  decision: ReviewDecision;
  otherComment: string;
};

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
      otherComment:
        typeof parsed.otherComment === "string" ? parsed.otherComment : "",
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
  // Approving also sets when the draft publishes, in place of the publish
  // button.
  autoPublish?: {
    // The revision's endpoints: `/toggle-auto-publish` and `/schedule-publish`.
    base: string;
    entityNoun: string;
    // Otherwise only a date is offered.
    whenApproved: boolean;
    // Under the choice, e.g. what won't happen when it publishes. Drawn before
    // it's chosen too, so it can load.
    note?: (chosen: boolean) => React.ReactNode;
  };
  // Shown with the publish option, e.g. what publishing leaves out.
  publishNote?: React.ReactNode;
  // Given as a function, it opens the form itself, e.g. from a menu item.
  trigger: React.ReactNode | ((openForm: () => void) => React.ReactNode);
  /** Prevents self-approval when blockSelfApproval is set. */
  isBlockedContributor?: boolean;
  // What the endpoint accepts from this viewer, one choice at a time.
  canComment?: boolean;
  canRequestChanges?: boolean;
  canApprove?: boolean;
  // sessionStorage key for persisting the in-progress draft (comment +
  // decision).
  storageKey: string;
  // Called after a successful submit-review. `publish` is true when the draft
  // should now publish: the parent's own flow does it, or an armed one has.
  // `autoPublishError` is why `autoPublish` couldn't be set; the approval stands.
  onSuccess: (opts?: {
    publish?: boolean;
    autoPublishError?: string | null;
  }) => void;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  // Opening selects this verdict, for a trigger that names one.
  decisionOnOpen?: "approve" | "request-changes";
  edit?: EditedReview;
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
  autoPublish,
  publishNote = null,
  trigger,
  isBlockedContributor = false,
  canComment = true,
  canRequestChanges = true,
  canApprove = true,
  onSuccess,
  side = "bottom",
  align = "end",
  storageKey: baseStorageKey,
  decisionOnOpen,
  edit,
  sheet = false,
}: Props) {
  const { apiCall } = useAuth();
  const refreshNotifications = useRefreshNotifications();
  const touchPhone = useMediaQuery(TOUCH_PHONE_QUERY);
  const tall = sheet && touchPhone;
  const [open, setOpen] = useState(false);
  const editorRef = useRef<RichTextEditorHandle>(null);
  const allowed: Record<ReviewDecision, boolean> = {
    Comment: canComment,
    "Requested Changes": canRequestChanges,
    Approved: canApprove && !isBlockedContributor,
  };
  const storageKey = edit ? `${baseStorageKey}:${edit.id}` : baseStorageKey;
  const initialComment = edit?.text ?? "";
  const initialDecision: ReviewDecision = edit
    ? edit.decision === "approve"
      ? "Approved"
      : "Requested Changes"
    : (REVIEW_DECISIONS.find((d) => allowed[d]) ?? "Comment");
  const [comment, setComment] = useState<string>(
    () => readReviewDraft(storageKey)?.comment ?? initialComment,
  );
  const [decision, setDecision] = useState<ReviewDecision>(() => {
    const saved = readReviewDraft(storageKey)?.decision;
    // A draft saved before this viewer's rights changed.
    return saved && allowed[saved] ? saved : initialDecision;
  });
  // Editing, another verdict is a new review with its own words; this holds
  // those of the one not shown.
  const [otherComment, setOtherComment] = useState(
    () => readReviewDraft(storageKey)?.otherComment ?? "",
  );
  const chooseDecision = (next: ReviewDecision) => {
    if (edit && next !== decision) {
      setComment(otherComment);
      setOtherComment(comment);
    }
    setDecision(next);
  };
  const [arming, setArming] = useState(false);
  const [publishMode, setPublishMode] = useState<AutoPublishMode>("approve");
  const [publishDate, setPublishDate] = useState("");
  const [lockEnabled, setLockEnabled] = useState(false);
  const [lockScope, setLockScope] = useState<AutoPublishLockScope>("draft");
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Persist the in-progress draft as it changes. An untouched draft is
  // removed so we don't leave stale keys around.
  useEffect(() => {
    if (!open) return;
    try {
      if (
        comment === initialComment &&
        decision === initialDecision &&
        !otherComment
      ) {
        window.sessionStorage.removeItem(storageKey);
      } else {
        window.sessionStorage.setItem(
          storageKey,
          JSON.stringify({ comment, decision, otherComment }),
        );
      }
    } catch {
      // ignore storage failures (private mode, quota, etc.)
    }
  }, [
    open,
    comment,
    decision,
    otherComment,
    initialComment,
    initialDecision,
    storageKey,
  ]);

  // Reset everything and drop the persisted draft (submit / cancel).
  const clearDraft = () => {
    setComment(initialComment);
    setOtherComment("");
    setDecision(initialDecision);
    setError(null);
    clearReviewDraft(storageKey);
  };

  // The same decision keeps the review given; only its words are saved.
  const savesText = !!edit && decision === initialDecision;
  const isApproval = decision === "Approved" && !savesText;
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
  const canPublishToo =
    isApproval && !autoPublishArmed && canReviewerPublish && !publishBlocked;
  const showPublishButton =
    canPublishToo && allowPublishOnApprove && !autoPublish;
  const armsPublish = canPublishToo && !!autoPublish && arming;
  const armMode: AutoPublishMode = autoPublish?.whenApproved
    ? publishMode
    : "date";

  // Verdicts (Approve / Request changes) may stand alone, but a plain
  // "Comment" decision with no text would create an empty log entry.
  const canSubmit =
    !uploading &&
    (savesText || allowed[decision]) &&
    (savesText
      ? comment.trim().length > 0 && comment !== initialComment
      : decision !== "Comment" || comment.trim().length > 0) &&
    (!armsPublish || armMode === "approve" || !!publishDate);

  const publishCtaLabel = publishHasMoreSteps
    ? "Approve and publish…"
    : "Approve and publish";

  const setAutoPublish = (base: string) =>
    armMode === "date"
      ? apiCall(`${base}/schedule-publish`, {
          method: "POST",
          body: JSON.stringify({
            scheduledPublishAt: publishDate,
            lockEdits: lockEnabled,
            lockOthers: lockEnabled && lockScope === "feature",
          }),
        })
      : apiCall(`${base}/toggle-auto-publish`, {
          method: "POST",
          body: JSON.stringify({ enabled: true }),
        });

  const submitReview = async () => {
    if (edit && savesText) {
      await edit.onSave(comment);
    } else if (onSubmit) {
      await onSubmit(GENERIC_DECISIONS[decision], comment);
    } else if (submitUrl) {
      await apiCall(submitUrl, {
        method: "POST",
        body: JSON.stringify({ comment, review: decision }),
      });
    }
  };

  const doSubmit = async (publish: boolean) => {
    setLoading(true);
    setError(null);
    try {
      await submitReview();
      // After the approval: set on an approved draft, it publishes at once, or
      // waits for the approvals still missing.
      const autoPublishError =
        armsPublish && autoPublish
          ? await setAutoPublish(autoPublish.base).then(
              () => null,
              (e: Error) => e.message || "Something went wrong",
            )
          : null;
      clearDraft();
      setOpen(false);
      void refreshNotifications();
      onSuccess({ publish, autoPublishError });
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
  const publishButton = showPublishButton && (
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
        doSubmit(willPublish || (armsPublish && armMode === "approve"))
      }
      loading={loading}
      disabled={!canSubmit}
    >
      {willPublish ? publishCtaLabel : savesText ? "Save" : "Submit"}
    </Button>
  );

  const publishChoice = autoPublish && (
    <AutoPublishFields
      approving
      armed={arming}
      setArmed={setArming}
      saving={loading}
      mode={armMode}
      setMode={setPublishMode}
      canChooseMode={autoPublish.whenApproved}
      notes={autoPublish.note?.(arming)}
      date={publishDate}
      setDate={setPublishDate}
      lockEnabled={lockEnabled}
      setLockEnabled={setLockEnabled}
      lockScope={lockScope}
      setLockScope={setLockScope}
      entityNoun={autoPublish.entityNoun}
    />
  );
  const title =
    edit && savesText ? EDIT_TITLES[edit.decision] : TITLES[decision];
  const heading = (
    <Flex align="center" gap="2">
      <DecisionIcon decision={decision} />
      <Heading as="h5" size="sm" mb="0">
        {title}
      </Heading>
    </Flex>
  );

  const content = (
    <Box className={tall ? styles.tall : undefined}>
      {sheet ? (
        // Actions in the header: away from the bar's button that opened the
        // sheet, and above the keyboard. Out of room, they wrap under it.
        <Box mb="3">
          <Flex align="center" gap="3" wrap="wrap">
            <Box flexGrow="1">{heading}</Box>
            <Flex gap="2" ml="auto">
              {cancelButton}
              {publishButton}
              {submitButton}
            </Flex>
          </Flex>
          <Collapse open={canPublishToo && !!autoPublish}>
            <Box pt="3">{publishChoice}</Box>
          </Collapse>
        </Box>
      ) : (
        <Box mb="3">{heading}</Box>
      )}

      <div className={tall ? styles.tallEditor : undefined}>
        <RichTextEditor
          ref={editorRef}
          value={comment}
          onChange={setComment}
          placeholder="Leave a comment…"
          height={tall ? "fill" : "md"}
          autoGrow={!tall}
          maxHeight="xl"
          simpleToolbar
          collapsibleToolbar
          onUploadingChange={setUploading}
          mentions
        />
      </div>

      <Box mt="5">
        <RadioGroup
          gap="2"
          value={decision}
          setValue={chooseDecision}
          options={[
            // Editing changes a verdict; a comment would leave it standing.
            ...(edit
              ? []
              : [
                  {
                    value: "Comment",
                    label: "Comment",
                    description: canComment
                      ? undefined
                      : "You don't have permission to comment on this draft.",
                    disabled: !canComment,
                  },
                ]),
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

      {showPublishButton && publishNote ? (
        <HelperText status="info" size="sm" mt="3">
          {publishNote}
        </HelperText>
      ) : null}

      {!sheet && (
        // Level with the choice's first line, so its date opens below them.
        <Flex gap="3" mt="5" align="start" justify="between">
          {canPublishToo && publishChoice && <Box pt="1">{publishChoice}</Box>}
          <Flex gap="2" ml="auto" flexShrink="0">
            {cancelButton}
            {publishButton}
            {submitButton}
          </Flex>
        </Flex>
      )}
    </Box>
  );

  const onOpenChange = (o: boolean) => {
    // Closing keeps the in-progress draft (persisted in sessionStorage); only
    // clear the transient error.
    if (!o) setError(null);
    if (o) {
      setArming(false);
      setPublishMode("approve");
      setPublishDate("");
      setLockEnabled(false);
    }
    // Every way into this review shares one draft; take up where the last
    // one left it, not where this one was when the page loaded.
    if (o && storageKey) {
      const saved = readReviewDraft(storageKey);
      setComment(saved?.comment ?? initialComment);
      setOtherComment(saved?.otherComment ?? "");
      setDecision(
        saved && allowed[saved.decision] ? saved.decision : initialDecision,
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

  const opensItself = typeof trigger === "function";
  const opener = opensItself ? trigger(() => onOpenChange(true)) : trigger;

  if (sheet) {
    const bottomSheet = (
      <BottomSheet
        open={open}
        onOpenChange={onOpenChange}
        title={title}
        tall={tall}
        trigger={opensItself ? undefined : opener}
      >
        {content}
      </BottomSheet>
    );
    return opensItself ? (
      <>
        {opener}
        {bottomSheet}
      </>
    ) : (
      bottomSheet
    );
  }

  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      // A grid, so what it holds fills the room a button would.
      trigger={
        opensItself ? <span style={{ display: "grid" }}>{opener}</span> : opener
      }
      anchorOnly={opensItself}
      content={content}
      side={side}
      align={align}
      showArrow={false}
      onOpenAutoFocus={focusEditor}
      contentStyle={{ padding: 16, width: 560, maxWidth: "calc(100vw - 32px)" }}
    />
  );
}
