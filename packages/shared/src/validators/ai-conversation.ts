import { z } from "zod";

// ---------------------------------------------------------------------------
// Content part validators (mirror AIChatMessage types in shared/ai-chat.ts)
// ---------------------------------------------------------------------------

// .passthrough() is used on all message and part validators so that any fields
// added to the AIChatMessage types in shared/ai-chat.ts are preserved on DB
// writes rather than silently stripped by Zod's default unknown-key behaviour.

const aiChatTextPartValidator = z
  .object({
    type: z.literal("text"),
    text: z.string(),
  })
  .passthrough();

const aiChatImagePartValidator = z
  .object({
    type: z.literal("image"),
    mediaType: z.string(),
    data: z.string(),
  })
  .passthrough();

const aiChatFilePartValidator = z
  .object({
    type: z.literal("file"),
    mediaType: z.string(),
    data: z.string(),
  })
  .passthrough();

const aiChatToolCallPartValidator = z
  .object({
    type: z.literal("tool-call"),
    toolCallId: z.string(),
    toolName: z.string(),
    args: z.record(z.string(), z.unknown()),
  })
  .passthrough();

export const aiChatToolResultPartValidator = z
  .object({
    type: z.literal("tool-result"),
    toolCallId: z.string(),
    toolName: z.string(),
    result: z.string(),
    isError: z.boolean().optional(),
    contentExpired: z.boolean().optional(),
  })
  .passthrough();

export const aiChatMentionValidator = z
  .object({
    type: z.enum(["metric", "factMetric", "metricGroup"]),
    id: z.string().min(1).max(64),
    name: z.string().min(1).max(200),
  })
  .strict();

/** Stored form. `stale` is server-set — the client cannot assert it. */
export const aiChatStoredMentionValidator = aiChatMentionValidator.extend({
  stale: z.boolean().optional(),
});

export const aiChatSkillsValidator = z.array(z.string().min(1).max(64));

// A product analytics agent snapshot id, e.g. "snap_7863070d_2"
export const aiChatSnapshotIdValidator = z
  .string()
  .regex(/^snap_[A-Za-z0-9_-]{1,96}$/);

// ---------------------------------------------------------------------------
// Message validators (discriminated on role)
// ---------------------------------------------------------------------------

const aiChatSystemMessageValidator = z
  .object({
    role: z.literal("system"),
    id: z.string(),
    ts: z.number(),
    content: z.string(),
  })
  .passthrough();

const aiChatUserMessageValidator = z
  .object({
    role: z.literal("user"),
    id: z.string(),
    ts: z.number(),
    content: z.union([
      z.string(),
      z.array(
        z.union([
          aiChatTextPartValidator,
          aiChatImagePartValidator,
          aiChatFilePartValidator,
        ]),
      ),
    ]),
    currentPage: z.string().max(2048).optional(),
    datasourceHint: z.string().max(256).optional(),
    mentions: aiChatStoredMentionValidator.array().optional(),
    skills: aiChatSkillsValidator.optional(),
    rerunSnapshotId: aiChatSnapshotIdValidator.optional(),
  })
  .passthrough();

const aiChatAssistantMessageValidator = z
  .object({
    role: z.literal("assistant"),
    id: z.string(),
    ts: z.number(),
    content: z.union([
      z.string(),
      z.array(
        z.union([
          aiChatTextPartValidator,
          aiChatImagePartValidator,
          aiChatFilePartValidator,
          aiChatToolCallPartValidator,
        ]),
      ),
    ]),
    isError: z.boolean().optional(),
  })
  .passthrough();

const aiChatToolMessageValidator = z
  .object({
    role: z.literal("tool"),
    id: z.string(),
    ts: z.number(),
    content: z.array(aiChatToolResultPartValidator),
  })
  .passthrough();

export const aiChatMessageValidator = z.discriminatedUnion("role", [
  aiChatSystemMessageValidator,
  aiChatUserMessageValidator,
  aiChatAssistantMessageValidator,
  aiChatToolMessageValidator,
]);

export type PersistedAIChatMessage = z.infer<typeof aiChatMessageValidator>;

// ---------------------------------------------------------------------------
// Pending agent action (deterministic mutation-confirmation gate)
// ---------------------------------------------------------------------------

/**
 * A mutating REST API call the agent has requested but that the harness has
 * parked pending explicit user confirmation. Stored on the conversation so
 * the exact call can be replayed deterministically when the user confirms on
 * a later turn — the model is never relied upon to re-issue it.
 */
export const aiAgentPendingActionValidator = z.object({
  id: z.string(),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: z.string(),
  query: z.record(z.string(), z.string()).optional(),
  body: z.unknown().optional(),
  /** Verb-first label for the change, e.g. "Launch experiment checkout-redesign". */
  title: z.string().optional(),
  /** Short human-readable description shown in the confirmation prompt. */
  summary: z.string(),
  createdAt: z.number(),
});

export type AIAgentPendingAction = z.infer<
  typeof aiAgentPendingActionValidator
>;

// ---------------------------------------------------------------------------
// Feedback validator
// ---------------------------------------------------------------------------

export const aiChatFeedbackRatingValidator = z.enum(["positive", "negative"]);

export type AIChatFeedbackRating = z.infer<
  typeof aiChatFeedbackRatingValidator
>;

export const aiChatFeedbackEntryValidator = z.object({
  messageId: z.string(),
  rating: aiChatFeedbackRatingValidator,
  comment: z.string(),
  userId: z.string(),
  createdAt: z.date(),
  updatedAt: z.date(),
});

export type AIChatFeedbackEntry = z.infer<typeof aiChatFeedbackEntryValidator>;

// ---------------------------------------------------------------------------
// Conversation document validator
// ---------------------------------------------------------------------------

// Older turns folded into a summary, which the model is sent in their place.
export const aiConversationCompactionValidator = z
  .object({
    summary: z.string(),
    /** The last message the summary covers. */
    throughMessageId: z.string(),
    /** Skills loaded in the summarized turns, named so the model loads them again. */
    skills: z.array(z.string()).optional(),
  })
  .strict();

export type AIConversationCompaction = z.infer<
  typeof aiConversationCompactionValidator
>;

export const aiConversationValidator = z
  .object({
    id: z.string(),
    organization: z.string(),
    dateCreated: z.date(),
    dateUpdated: z.date(),
    userId: z.string(),
    /** Discriminator so each agent only loads its own conversations. */
    agentType: z.string(),
    title: z.string(),
    messages: z.array(aiChatMessageValidator),
    isStreaming: z.boolean(),
    lastStreamedAt: z.date(),
    lastAccessedAt: z.date(),
    /** Cached count of messages — updated on persist to avoid loading full messages for list views. */
    messageCount: z.number(),
    /** Truncated text of the first user message — updated on persist for sidebar preview. */
    preview: z.string(),
    model: z.string().optional(),
    feedback: z.array(aiChatFeedbackEntryValidator).optional(),
    /**
     * Set when the agent has requested a mutating API call and is waiting for
     * the user to confirm. Replayed deterministically by the harness on
     * confirm; `null`/absent means there is no pending action.
     */
    pendingAction: aiAgentPendingActionValidator.nullable().optional(),
    compaction: aiConversationCompactionValidator.optional(),
    /** Input tokens of the latest model step: the whole request, system prompt and tools included. */
    lastInputTokens: z.number().optional(),
    /** The last message of a fold whose summary failed, so it isn't retried every turn. */
    compactionFailedThrough: z.string().nullable().optional(),
    /**
     * Set by the result retention job: tool results older than this hold no
     * warehouse rows. Conversations updated since need another pass.
     */
    toolResultsExpiredThrough: z.date().optional(),
    /** The same, for assistant reply text (the AI chat retention policy). */
    repliesExpiredThrough: z.date().optional(),
  })
  .strict();

export type AIConversationInterface = z.infer<typeof aiConversationValidator>;

export type AIConversationWithoutMessages = Omit<
  AIConversationInterface,
  "messages"
>;
