import { Box, Flex, IconButton } from "@radix-ui/themes";
import {
  ComponentProps,
  createContext,
  forwardRef,
  ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  PiArrowBendUpLeft,
  PiChatText,
  PiCheckCircle,
  PiFlag,
  PiFlagFill,
  PiPencilSimple,
  PiSparkle,
  PiTrash,
  PiX,
} from "react-icons/pi";
import { DashboardCommentThreadInterface } from "shared/enterprise";
import { date, datetime } from "shared/dates";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import { TextField } from "@/ui/TextField";
import Button from "@/ui/Button";
import Badge from "@/ui/Badge";
import Checkbox from "@/ui/Checkbox";
import Tooltip from "@/ui/Tooltip";
import { Popover } from "@/ui/Popover";
import Text from "@/ui/Text";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import Markdown from "@/components/Markdown/Markdown";
import CommentCard from "@/components/Comments/CommentCard";
import CommentComposer from "@/components/Comments/CommentComposer";
import type { ChartAnnotation } from "@/enterprise/components/ProductAnalytics/chartAnnotations";
import { ASK_AI_NAME, blockRefMessage } from "./DashboardBuilderRail";
import styles from "./DashboardBuilder.module.scss";

// What blocks can do with the AI Assistant; absent where there is none.
export interface DashboardCommentsAssistant {
  open: () => void;
  // Absent while a message cannot be sent, such as mid-reply.
  send?: (text: string) => void;
}

interface DashboardComments {
  threads: DashboardCommentThreadInterface[];
  add: (input: {
    threadId?: string;
    blockId?: string;
    annotationDate?: string;
    annotationEndDate?: string;
    content: string;
    sentToAI?: boolean;
    replyTo?: number;
  }) => Promise<void>;
  // With a comment index, resolves that comment; without one, the whole thread.
  resolve: (
    threadId: string,
    comment?: number,
    resolved?: boolean,
  ) => Promise<void>;
  editAnnotation: (
    threadId: string,
    input: {
      annotationDate: string;
      annotationEndDate?: string;
      content: string;
    },
  ) => Promise<void>;
  // The annotation open in its block's form, such as from its flag on the chart.
  editing: string | null;
  // With an error when a failed action is what opened it.
  setEditing: (threadId: string | null, error?: string) => void;
  editingError: string | null;
  // Off for people who can read the dashboard but not comment on it.
  canComment: boolean;
  // An annotation is changed or deleted by its author or someone who can edit the dashboard.
  canChange: (thread: DashboardCommentThreadInterface) => boolean;
  error?: string;
  assistant?: DashboardCommentsAssistant;
}

const DashboardCommentsContext = createContext<DashboardComments | null>(null);

// Blocks only show comments under this; experiment dashboards have none.
export function DashboardCommentsProvider({
  enabled = true,
  canComment,
  canEdit,
  dashboardId,
  version,
  assistant,
  children,
}: {
  // Off: blocks show no comment or annotation buttons.
  enabled?: boolean;
  canComment: boolean;
  canEdit: boolean;
  dashboardId: string;
  // The version on screen: threads started on a later one are hidden.
  version: number;
  assistant?: DashboardCommentsAssistant;
  children: ReactNode;
}) {
  const { apiCall } = useAuth();
  const { userId } = useUser();
  const { data, error, mutate } = useApi<{
    threads: DashboardCommentThreadInterface[];
  }>(`/dashboards/${dashboardId}/comments`, { shouldRun: () => enabled });
  // Stable between renders: charts redraw when their annotations change identity.
  const threads = useMemo(
    () => (data?.threads ?? []).filter((t) => t.version <= version),
    [data, version],
  );
  const [editing, setEditingId] = useState<string | null>(null);
  const [editingError, setEditingError] = useState<string | null>(null);
  const call = async (path: string, method: string, body: unknown) => {
    await apiCall(`/dashboards/${dashboardId}/comments${path}`, {
      method,
      body: JSON.stringify(body),
    });
    await mutate();
  };
  if (!enabled) return <>{children}</>;
  return (
    <DashboardCommentsContext.Provider
      value={{
        threads,
        add: (input) => call("", "POST", input),
        resolve: (threadId, comment, resolved = true) =>
          call(`/${threadId}`, "PUT", { resolved, comment }),
        editAnnotation: (threadId, input) =>
          call(`/${threadId}/annotation`, "PUT", input),
        editing,
        setEditing: (threadId, error) => {
          setEditingId(threadId);
          setEditingError(error ?? null);
        },
        editingError,
        canComment,
        canChange: (thread) =>
          canComment && (canEdit || thread.comments[0]?.userId === userId),
        error: error?.message,
        assistant,
      }}
    >
      {children}
    </DashboardCommentsContext.Provider>
  );
}

// Asks the assistant about this block: the question is sent with a link to it.
export function DashboardBlockAskAI({ blockId, blockTitle }: BlockProps) {
  const assistant = useContext(DashboardCommentsContext)?.assistant;
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState("");
  if (!assistant) return null;
  const send = assistant.send;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      triggerAsChild
      side="bottom"
      align="end"
      trigger={
        <BlockActionButton
          tip="Ask AI"
          aria-label={`Ask AI about ${blockTitle}`}
        >
          <PiSparkle />
        </BlockActionButton>
      }
      content={
        <Flex asChild direction="column" gap="4" width="360px">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!send || !question.trim()) return;
              send(
                blockRefMessage(
                  { id: blockId, title: blockTitle },
                  question.trim(),
                ),
              );
              setQuestion("");
              setOpen(false);
            }}
          >
            <Flex align="center" gap="2">
              <PiSparkle color="var(--violet-11)" />
              <Heading as="h3" size="sm" mb="0">
                <Text as="div" weight="semibold" truncate>
                  Ask About {blockTitle}
                </Text>
              </Heading>
            </Flex>
            <TextField
              autoFocus
              aria-label="Question"
              placeholder="e.g. Why did this drop last week?"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
            />
            <Flex align="center" justify="between" gap="3">
              <Text size="sm" color="text-low">
                {send
                  ? `The answer appears in ${ASK_AI_NAME}.`
                  : `Wait for ${ASK_AI_NAME} to finish its reply.`}
              </Text>
              <Button
                type="submit"
                size="sm"
                disabled={!send || !question.trim()}
              >
                Ask
              </Button>
            </Flex>
          </form>
        </Flex>
      }
    />
  );
}

type BlockProps = { blockId: string; blockTitle: string };

// A block's square icon button, named by its tooltip; passes on what a popover puts on its trigger.
export const BlockActionButton = forwardRef<
  HTMLButtonElement,
  { tip: string } & ComponentProps<typeof IconButton>
>(({ tip, ...props }, ref) => (
  <Tooltip content={tip}>
    <IconButton ref={ref} variant="ghost" size="1" {...props} />
  </Tooltip>
));
BlockActionButton.displayName = "BlockActionButton";

export function DashboardBlockComments({ blockId, blockTitle }: BlockProps) {
  const comments = useContext(DashboardCommentsContext);
  const { users } = useUser();
  const [error, setError] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<{
    id: string;
    to: string;
    index: number;
  } | null>(null);
  const [sendToAI, setSendToAI] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  if (!comments) return null;

  const threads = comments.threads.filter(
    (t) => t.blockId === blockId && !t.annotationDate,
  );
  // An older thread resolved whole has no resolver on its comments.
  const isResolved = (
    t: DashboardCommentThreadInterface,
    c: DashboardCommentThreadInterface["comments"][number],
  ) => !!(t.resolved || c.resolvedBy);
  const open = threads.flatMap((t) =>
    t.comments.filter((c) => !isResolved(t, c)),
  );
  const replyThread = threads.find((t) => t.id === replyTo?.id);
  const send = comments.assistant?.send;

  return (
    <Popover
      triggerAsChild
      side="bottom"
      align="end"
      open={isOpen}
      onOpenChange={setIsOpen}
      // A long thread scrolls instead of pushing the form off screen.
      maxHeight={480}
      trigger={
        <BlockActionButton
          tip="Comment"
          color="gray"
          aria-label={`Comments on ${blockTitle}${
            open.length ? ` (${open.length} open)` : ""
          }`}
          // Wide enough for the count of open comments.
          style={
            open.length ? { width: "auto", gap: "var(--space-1)" } : undefined
          }
        >
          <PiChatText />
          {open.length || null}
        </BlockActionButton>
      }
      content={
        <Flex direction="column" gap="2" width="360px">
          <Flex align="center" gap="2">
            <PiChatText color="var(--slate-10)" />
            <Box flexGrow="1" minWidth="0">
              <Heading as="h3" size="sm" mb="0">
                <Text as="div" weight="semibold" truncate>
                  {blockTitle}
                </Text>
              </Heading>
            </Box>
            <IconButton
              variant="ghost"
              color="gray"
              size="1"
              aria-label="Close comments"
              onClick={() => setIsOpen(false)}
            >
              <PiX />
            </IconButton>
          </Flex>
          {threads.map((t) => {
            return (
              <Flex key={t.id} direction="column" gap="1">
                {t.comments.map((c, i) => {
                  const user = users.get(c.userId);
                  const by = user?.name || "this comment";
                  const resolved = isResolved(t, c);
                  const resolver = c.resolvedBy
                    ? users.get(c.resolvedBy)?.name
                    : "";
                  const source =
                    c.replyTo !== undefined ? t.comments[c.replyTo] : undefined;
                  return (
                    <Flex
                      key={i}
                      id={`comment-${t.id}-${i}`}
                      direction="column"
                      gap="1"
                      // Room above and right of the card for the highlight when a reply's quote jumps here.
                      pt="1"
                      pr="1"
                    >
                      <CommentCard
                        compact
                        user={{
                          type: "dashboard",
                          id: c.userId,
                          email: user?.email ?? "",
                          name: user?.name ?? "",
                        }}
                        metadata={`commented on ${datetime(c.date)}`}
                        body={
                          <>
                            {source ? (
                              <Box mb="1">
                                <Button
                                  variant="ghost"
                                  color="gray"
                                  size="xs"
                                  truncate
                                  icon={<PiArrowBendUpLeft />}
                                  style={{ maxWidth: "100%" }}
                                  onClick={() => {
                                    const el = document.getElementById(
                                      `comment-${t.id}-${c.replyTo}`,
                                    );
                                    el?.scrollIntoView({ block: "nearest" });
                                    el?.animate(
                                      [
                                        { background: "var(--violet-a4)" },
                                        { background: "transparent" },
                                      ],
                                      { duration: 1200 },
                                    );
                                  }}
                                >
                                  {users.get(source.userId)?.name || "Comment"}:{" "}
                                  {source.content.split("\n")[0]}
                                </Button>
                              </Box>
                            ) : null}
                            <Box
                              className={
                                resolved ? styles.resolvedComment : undefined
                              }
                            >
                              <Markdown>{c.content}</Markdown>
                            </Box>
                            {c.sentToAI ? (
                              <Box mt="2">
                                {comments.assistant ? (
                                  <Button
                                    variant="soft"
                                    size="sm"
                                    icon={<PiSparkle />}
                                    onClick={comments.assistant.open}
                                  >
                                    Sent to AI · View in {ASK_AI_NAME}
                                  </Button>
                                ) : (
                                  <Badge
                                    size="xs"
                                    variant="soft"
                                    color="violet"
                                    label="Sent to AI"
                                  />
                                )}
                              </Box>
                            ) : null}
                          </>
                        }
                      />
                      {resolved ? (
                        <Flex justify="end" align="center" gap="2">
                          <Text size="sm" color="text-low">
                            {resolver ? `${resolver} · ` : ""}Resolved at{" "}
                            {datetime(c.resolvedAt ?? t.dateUpdated)}
                          </Text>
                          {comments.canComment ? (
                            <Button
                              variant="ghost"
                              color="gray"
                              size="sm"
                              setError={setError}
                              aria-label={`Unresolve comment by ${by}`}
                              onClick={() => comments.resolve(t.id, i, false)}
                            >
                              Unresolve
                            </Button>
                          ) : null}
                        </Flex>
                      ) : comments.canComment ? (
                        // Indented so the buttons line up with the comment card, past the avatar.
                        <Flex gap="1" pl="6">
                          <Button
                            variant="ghost"
                            color="gray"
                            size="sm"
                            aria-label={`Reply to ${by}`}
                            onClick={() =>
                              setReplyTo({ id: t.id, to: by, index: i })
                            }
                          >
                            Reply
                          </Button>
                          <Button
                            variant="ghost"
                            color="gray"
                            size="sm"
                            icon={<PiCheckCircle />}
                            setError={setError}
                            aria-label={`Resolve comment by ${by}`}
                            onClick={() => comments.resolve(t.id, i)}
                          >
                            Resolve
                          </Button>
                        </Flex>
                      ) : null}
                    </Flex>
                  );
                })}
              </Flex>
            );
          })}
          {threads.length === 0 && !comments.canComment ? (
            <Text size="sm" color="text-low">
              No comments on this block.
            </Text>
          ) : null}
          {error || comments.error ? (
            <HelperText status="error">{error || comments.error}</HelperText>
          ) : null}
          {replyThread ? (
            <Flex align="center" gap="1">
              <PiArrowBendUpLeft color="var(--slate-10)" />
              <Text size="sm" color="text-low">
                Replying to {replyTo?.to}
              </Text>
              <IconButton
                variant="ghost"
                color="gray"
                size="1"
                aria-label="Cancel reply"
                onClick={() => setReplyTo(null)}
              >
                <PiX />
              </IconButton>
            </Flex>
          ) : null}
          {comments.canComment ? (
            <CommentComposer
              // The editor reads its placeholder once.
              key={replyThread?.id ?? ""}
              compact
              height="xs"
              cta={sendToAI && send ? "Post and send" : "Post"}
              placeholder={replyThread ? "Write a reply…" : "Add a comment…"}
              footerStart={
                send ? (
                  <Box flexGrow="1">
                    <Tooltip
                      content={`Also posts in ${ASK_AI_NAME}, which can change the draft`}
                    >
                      <span>
                        <Checkbox
                          size="sm"
                          labelSize="sm"
                          weight="medium"
                          label={
                            <Flex align="center" gap="1">
                              <PiSparkle />
                              Send to AI
                            </Flex>
                          }
                          value={sendToAI}
                          setValue={setSendToAI}
                        />
                      </span>
                    </Tooltip>
                  </Box>
                ) : null
              }
              onSubmit={async (content) => {
                const toAI = sendToAI && !!send;
                await comments.add({
                  ...(replyThread && replyTo
                    ? { threadId: replyThread.id, replyTo: replyTo.index }
                    : { blockId }),
                  content,
                  ...(toAI ? { sentToAI: true } : {}),
                });
                // The author's own words, so they go over as their message about this block.
                if (toAI) {
                  send(
                    blockRefMessage(
                      { id: blockId, title: blockTitle },
                      content,
                      true,
                    ),
                  );
                }
                setReplyTo(null);
                setSendToAI(false);
              }}
            />
          ) : (
            <HelperText status="info">
              You can read comments here but not add them.
            </HelperText>
          )}
        </Flex>
      }
    />
  );
}

type BlockAnnotation = ChartAnnotation & { id: string };

// The dated notes to draw on a block's chart; empty outside a comments provider.
export function useBlockAnnotations(blockId?: string): BlockAnnotation[] {
  const comments = useContext(DashboardCommentsContext);
  const { users } = useUser();
  // Read on click, so a new context does not redraw the chart.
  const latest = useRef(comments);
  useEffect(() => {
    latest.current = comments;
  });
  const threads = comments?.threads;
  const canChange = comments?.canChange;
  return useMemo(
    () =>
      (threads ?? []).flatMap((t) => {
        if (t.blockId !== blockId || !t.annotationDate || t.resolved) return [];
        const first = t.comments[0];
        const author = first ? users.get(first.userId)?.name : "";
        return [
          {
            id: t.id,
            date: t.annotationDate,
            endDate: t.annotationEndDate,
            text: first?.content ?? "",
            byline: first
              ? `${author ? `${author} · ` : ""}added ${date(first.date)}`
              : undefined,
            ...(canChange?.(t)
              ? {
                  onEdit: () => latest.current?.setEditing(t.id),
                  // A failed delete opens the form with its error, where it can be retried.
                  onDelete: () =>
                    latest.current
                      ?.resolve(t.id)
                      .catch((e) =>
                        latest.current?.setEditing(t.id, e.message),
                      ),
                }
              : {}),
          },
        ];
      }),
    // canChange is new each render; it only reads what these already cover.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [threads, blockId, users, comments?.canComment],
  );
}

// Beside the block's title: how many notes its chart carries.
export function DashboardBlockAnnotationBadge({
  blockId,
}: {
  blockId: string;
}) {
  const count = useBlockAnnotations(blockId).length;
  if (!count) return null;
  return (
    <Badge
      size="xs"
      variant="soft"
      color="amber"
      ml="2"
      label={
        <Flex align="center" gap="1">
          <PiFlagFill />
          {count} {count === 1 ? "annotation" : "annotations"}
        </Flex>
      }
    />
  );
}

export function DashboardBlockAnnotations({ blockId, blockTitle }: BlockProps) {
  const comments = useContext(DashboardCommentsContext);
  const annotations = useBlockAnnotations(blockId);
  const [adding, setAdding] = useState(false);
  // Someone who cannot comment still reads the notes here.
  if (!comments || (!comments.canComment && !annotations.length)) return null;
  const editing = annotations.find((a) => a.id === comments.editing) ?? null;
  const close = () => {
    setAdding(false);
    if (editing) comments.setEditing(null);
  };

  return (
    <Popover
      open={adding || !!editing}
      onOpenChange={(o) => (o ? setAdding(true) : close())}
      triggerAsChild
      side="bottom"
      align="end"
      trigger={
        <BlockActionButton
          tip={comments.canComment ? "Annotate" : "Annotations"}
          color="gray"
          aria-label={`${comments.canComment ? "Annotate" : "Annotations on"} ${blockTitle}`}
        >
          <PiFlag />
        </BlockActionButton>
      }
      content={
        <AnnotationForm
          key={editing?.id ?? "new"}
          blockId={blockId}
          comments={comments}
          annotations={annotations}
          editing={editing}
          onClose={close}
        />
      }
    />
  );
}

// Keyed by the note being changed, so its fields start from that note.
function AnnotationForm({
  blockId,
  comments,
  annotations,
  editing,
  onClose,
}: {
  blockId: string;
  comments: DashboardComments;
  annotations: BlockAnnotation[];
  editing: BlockAnnotation | null;
  onClose: () => void;
}) {
  const [day, setDay] = useState(editing?.date ?? "");
  const [endDay, setEndDay] = useState(editing?.endDate ?? "");
  const [text, setText] = useState(editing?.text ?? "");
  const [error, setError] = useState<string | null>(comments.editingError);
  const [saving, setSaving] = useState(false);
  return (
    <Flex asChild direction="column" gap="4" width="360px">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!day || !text.trim() || saving) return;
          setError(null);
          setSaving(true);
          const input = {
            annotationDate: day,
            ...(endDay && endDay > day ? { annotationEndDate: endDay } : {}),
            content: text,
          };
          (editing
            ? comments.editAnnotation(editing.id, input)
            : comments.add({ blockId, ...input })
          )
            .then(onClose)
            .catch((e) => {
              setError(e.message);
              setSaving(false);
            });
        }}
      >
        {annotations.length ? (
          <div className={styles.annotationList}>
            {annotations.map((a) => {
              const days = `${date(a.date, "UTC")}${
                a.endDate ? ` – ${date(a.endDate, "UTC")}` : ""
              }`;
              return (
                <Flex
                  key={a.id}
                  align="center"
                  gap="2"
                  className={styles.annotationRow}
                  data-editing={a.id === editing?.id}
                >
                  <Flex direction="column" flexGrow="1" minWidth="0">
                    <Text size="sm" color="text-low">
                      {days}
                    </Text>
                    <Text weight="medium" truncate>
                      {a.text}
                    </Text>
                  </Flex>
                  {a.onEdit ? (
                    <>
                      <IconButton
                        type="button"
                        variant="ghost"
                        color="gray"
                        size="1"
                        aria-label={`Edit annotation on ${days}`}
                        onClick={() => comments.setEditing(a.id)}
                      >
                        <PiPencilSimple />
                      </IconButton>
                      <IconButton
                        type="button"
                        variant="ghost"
                        color="gray"
                        size="1"
                        aria-label={`Delete annotation on ${days}`}
                        onClick={() => {
                          setError(null);
                          comments
                            .resolve(a.id)
                            .catch((e) => setError(e.message));
                        }}
                      >
                        <PiTrash />
                      </IconButton>
                    </>
                  ) : null}
                </Flex>
              );
            })}
          </div>
        ) : null}
        {comments.canComment ? (
          <>
            <Flex align="center" gap="2">
              <span className={styles.annotationIcon}>
                <PiFlagFill />
              </span>
              <Heading as="h3" size="sm" mb="0">
                {editing ? "Edit Annotation" : "Add Annotation"}
              </Heading>
            </Flex>
            <Flex gap="3">
              <Box flexGrow="1" flexBasis="0" minWidth="0">
                <TextField
                  label="Date"
                  labelSize="sm"
                  labelWeight="regular"
                  type="date"
                  max="9999-12-31"
                  value={day}
                  onChange={(e) => {
                    setDay(e.target.value);
                    // ISO days compare as text.
                    if (endDay && endDay <= e.target.value) setEndDay("");
                  }}
                />
              </Box>
              <Box flexGrow="1" flexBasis="0" minWidth="0">
                <TextField
                  label="End (optional)"
                  labelSize="sm"
                  labelWeight="regular"
                  type="date"
                  min={day}
                  max="9999-12-31"
                  value={endDay}
                  onChange={(e) => setEndDay(e.target.value)}
                />
              </Box>
            </Flex>
            <TextField
              label="Note"
              labelSize="sm"
              labelWeight="regular"
              placeholder="e.g. Pricing page deploy"
              maxLength={80}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <HelperText status="info">
              Everyone who views this chart sees its annotations.
            </HelperText>
          </>
        ) : null}
        {error || comments.error ? (
          <HelperText status="error">{error || comments.error}</HelperText>
        ) : null}
        {comments.canComment ? (
          <Flex justify="end" gap="2">
            <Button
              variant="ghost"
              color="gray"
              size="sm"
              onClick={() => (editing ? comments.setEditing(null) : onClose())}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              type="submit"
              loading={saving}
              disabled={!day || !text.trim()}
            >
              {editing ? "Save" : "Add to chart"}
            </Button>
          </Flex>
        ) : null}
      </form>
    </Flex>
  );
}
