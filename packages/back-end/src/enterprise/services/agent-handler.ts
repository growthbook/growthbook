import { randomUUID } from "crypto";
import type { Response } from "express";
import type { ModelMessage, ToolSet, TextStreamPart } from "ai";
import type { AIModel, AIPromptType } from "shared/ai";
import type { AIChatMention, AIChatMessage } from "shared/ai-chat";
import { getMessageText, stringifyToolResultForStorage } from "shared/ai-chat";
import type { AIAgentPendingAction } from "shared/validators";
import { offScreenDashboardWriteRejection } from "shared/enterprise";
import type { ReqContext } from "back-end/types/request";
import type { AuthRequest } from "back-end/src/types/AuthRequest";
import type { AIConversationModel } from "back-end/src/models/AIConversationModel";
import {
  dispatchForAgent,
  type DispatchInput,
} from "back-end/src/agent/dispatcher";
import {
  getContextFromReq,
  getAISettingsForOrg,
  getAllowedAIModel,
} from "back-end/src/services/organizations";
import {
  streamingChatCompletion,
  simpleCompletion,
} from "back-end/src/enterprise/services/ai";
import {
  type ConversationBuffer,
  loadOrInitConversation,
  persistConversation,
} from "back-end/src/enterprise/services/conversation-buffer";
import {
  getBackendFeatureValue,
  getTrustedOrgAttributes,
} from "back-end/src/services/growthbook";
import {
  pairToolResults,
  toModelMessages,
} from "back-end/src/enterprise/services/ai-chat-to-model";
import {
  SUMMARY_INSTRUCTIONS,
  nextCompaction,
  planCompaction,
  summaryMessage,
  summaryPrompt,
} from "back-end/src/enterprise/services/conversation-compaction";
import { logger } from "back-end/src/util/logger";
import {
  runAIEnabledGates,
  enforceAIUsageCap,
  assertAIEnabled,
  assertAIAccess,
  buildSystemPromptForRequest,
} from "back-end/src/enterprise/services/ai-access";
import {
  setSseHeaders,
  createEmit,
  serializeUnknownForSSE,
} from "back-end/src/enterprise/services/sse-utils";
import {
  StreamProcessor,
  getErrorMessage,
  type AgentEmit,
  type AgentStreamPart,
} from "back-end/src/enterprise/services/stream-processor";

// Re-export symbols that external consumers import from this module.
export type { AgentEmit } from "back-end/src/enterprise/services/stream-processor";
export {
  MAX_SSE_TOOL_JSON_LENGTH,
  serializeUnknownForSSE,
} from "back-end/src/enterprise/services/sse-utils";

// =============================================================================
// Public types
// =============================================================================

export interface SkillLoadResult {
  status: "ok";
  name: string;
  description: string;
  body: string;
}

export interface AgentConfig<TParams = unknown> {
  /** Unique key that scopes conversations to this agent (e.g. "product-analytics"). */
  agentType: string;
  promptType: AIPromptType;

  /** Parse agent-specific params from the full request body */
  parseParams: (body: Record<string, unknown>) => TParams;

  /** The page an agent that lives on one page is on, when the request carries none. */
  currentPage?: (params: TParams) => string;

  /** Build the system prompt for the current request */
  buildSystemPrompt: (ctx: ReqContext, params: TParams) => Promise<string>;

  /**
   * When true, a `datasourceId` on the request body is persisted on the user
   * message as a soft `datasourceHint` and surfaced to the LLM via an
   * `[Active product-analytics datasource: …]` prefix (see `toModelMessages`).
   * Kept off the static system prompt so the prompt stays cache-friendly.
   * Agents that scope themselves to a datasource via params (e.g. PA chat)
   * leave this off and use the param directly instead.
   */
  injectDatasourceHint?: boolean;

  /**
   * Build the tool set for the current request.
   * The `buffer` provides sync access to the conversation's messages and
   * metadata within tool execute functions. The `emit` function writes SSE
   * events directly from within tool execute functions, allowing tools to
   * stream rich artifacts (e.g. chart-result) before the AI SDK yields the
   * tool-result stream part.
   */
  buildTools: (
    ctx: ReqContext,
    buffer: ConversationBuffer,
    params: TParams,
    emit?: AgentEmit,
  ) => ToolSet;

  /**
   * Slash-command resolver. Seeded calls use the same shape as a real
   * `loadSkill` result. Unset (PA chat) makes any `skill` on the body a no-op.
   */
  resolveSkill?: (ctx: ReqContext, name: string) => SkillLoadResult | undefined;

  /** Skills every conversation needs, seeded on its first message to save the steps that load them. */
  initialSkills?: (params: TParams) => string[];

  /**
   * Annotate @-mentions with `stale` when they're out of scope for this turn.
   * Stale mentions still reach the model so it can say they're unavailable.
   */
  resolveMentions?: (
    ctx: ReqContext,
    mentions: AIChatMention[],
    params: TParams,
  ) => Promise<AIChatMention[]>;

  temperature?: number;
  maxSteps?: number;

  /**
   * Called at the start of each request, before streaming begins.
   * Use this for per-request state initialization (e.g. resetting slot counters).
   */
  onStreamStart?: (conversationId: string) => void;

  /**
   * Called after the stream completes (or errors), before the response is closed.
   * Use this to clean up per-request in-memory state.
   */
  onCleanup?: (conversationId: string) => void;

  /**
   * Called after the default SSE mapping for every AI SDK stream part.
   * Use this to emit additional events. Default events (text-delta,
   * tool-call-start, tool-call-args-delta, tool-call-input, tool-call-end with
   * output, tool-call-error, reasoning-delta, error) are always emitted.
   */
  onLLMEvent?: (part: TextStreamPart<ToolSet>, emit: AgentEmit) => void;

  /**
   * Maximum consecutive tool-call errors (SDK errors, invalid inputs, or
   * application-level `{ status: "error" }` results) before the agent aborts
   * with a user-facing message. Defaults to 3.
   */
  maxConsecutiveToolErrors?: number;

  /** Tool results that end the turn without another model step. */
  terminalToolNames?: readonly string[];
}

// =============================================================================
// Internal types
// =============================================================================

type AgentRequestBody = {
  message: string;
  conversationId: string;
  model: AIModel;
  /**
   * Optional URL the user was on when they sent this message. Persisted
   * on the resulting `AIChatUserMessage` and surfaced to the LLM via a
   * `[Page context: …]` prefix in `toModelMessages`. Per-agent routers
   * decide whether to accept this field on the wire — agents that don't
   * need page awareness (e.g. PA chat) just won't pass it through.
   */
  currentPage?: string;
  /**
   * Optional product-analytics datasource the client had selected. When the
   * agent config sets `injectDatasourceHint`, this is persisted on the user
   * message as a soft `datasourceHint` (see `AIChatUserMessage`).
   */
  datasourceId?: string;
  mentions?: AIChatMention[];
  skills?: string[];
} & Record<string, unknown>;

type ErrorPart = Extract<AgentStreamPart, { type: "error" }>;

// =============================================================================
// Active stream registry (supports explicit cancel via separate HTTP request)
// =============================================================================

const activeStreamControllers = new Map<string, AbortController>();

const SSE_KEEPALIVE_MS = 15_000;
// Keep this below the client's 60-second stale-stream threshold.
const DB_HEARTBEAT_MS = 30_000;
const PUBLIC_STREAM_ERROR =
  "The assistant ran into an unexpected error. Please try again.";

// SSE pings keep the connection open; Mongo updates support reloads and
// cancellation handled by another server instance.
function startStreamHeartbeats({
  conversations,
  conversationId,
  emit,
  onCancelled,
}: {
  conversations: AIConversationModel;
  conversationId: string;
  emit: AgentEmit;
  onCancelled: () => void;
}) {
  const sseKeepalive = setInterval(
    () => emit("keepalive", {}),
    SSE_KEEPALIVE_MS,
  );

  let bumpInFlight = false;
  const dbHeartbeat = setInterval(() => {
    if (bumpInFlight) return;
    bumpInFlight = true;
    void conversations
      .touchStreamedAt(conversationId)
      .then((doc) => {
        if (doc && !doc.isStreaming) {
          stopSseKeepalive();
          stopDbHeartbeat();
          onCancelled();
        }
      })
      .catch((err) => {
        logger.debug(
          `Keepalive bump failed for conversation ${conversationId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      })
      .finally(() => {
        bumpInFlight = false;
      });
  }, DB_HEARTBEAT_MS);

  const stopSseKeepalive = (): void => {
    clearInterval(sseKeepalive);
  };

  const stopDbHeartbeat = (): void => {
    clearInterval(dbHeartbeat);
  };

  return { stopSseKeepalive, stopDbHeartbeat };
}

/**
 * Abort the active LLM stream for a conversation. Called from the cancel
 * endpoint — returns true if there was a stream to abort.
 */
export function cancelAgentStream(conversationId: string): boolean {
  const controller = activeStreamControllers.get(conversationId);
  if (controller) {
    controller.abort();
    return true;
  }
  return false;
}

// =============================================================================
// Main entry — Express handler factory
// =============================================================================

export function createAgentHandler<TParams>(config: AgentConfig<TParams>) {
  return async (
    req: AuthRequest<AgentRequestBody>,
    res: Response,
  ): Promise<void> => {
    const body = req.body as AgentRequestBody;
    const { conversationId } = body;
    const context = getContextFromReq(req);

    config.onStreamStart?.(conversationId);

    if (!(await runAIEnabledGates(context, res))) {
      return;
    }

    const params = config.parseParams(body);
    const {
      system,
      orgAdditionalPrompt,
      overrideModel: dbOverrideModel,
    } = await buildSystemPromptForRequest(context, config, params);
    const buffer = await loadOrInitConversation(
      context.models.aiConversations,
      conversationId,
      context.userId,
      config.agentType,
    );

    let transportEmit: AgentEmit | undefined;
    await executeAgentTurn({
      context,
      config,
      body,
      params,
      buffer,
      system,
      orgAdditionalPrompt,
      dbOverrideModel,
      prepareTransport: () => {
        setSseHeaders(res);
        transportEmit = createEmit(res, buffer);
        return transportEmit;
      },
      enforceUsageCap: (model) => enforceAIUsageCap(context, res, model),
      onBeforeStream: (stopKeepalive) => res.on("close", stopKeepalive),
      finish: () => {
        if (!res.writableFinished && !res.destroyed) {
          transportEmit?.("done", {});
          res.end();
        }
      },
    });
  };
}

/**
 * Run one agent turn: resolve the model, apply the usage cap, handle any parked
 * mutation, stream the completion, and persist. Transport-agnostic — the SSE
 * handler and the headless runner both drive it, differing only in `emit` and
 * the optional HTTP hooks.
 */
async function executeAgentTurn<TParams>({
  context,
  config,
  body,
  params,
  buffer,
  system,
  orgAdditionalPrompt,
  dbOverrideModel,
  prepareTransport,
  beforeResolvePendingAction,
  enforceUsageCap,
  onBeforeStream,
  finish,
  signal,
}: {
  context: ReqContext;
  config: AgentConfig<TParams>;
  body: AgentRequestBody;
  params: TParams;
  buffer: ConversationBuffer;
  system: string;
  orgAdditionalPrompt: unknown;
  dbOverrideModel: AIModel | undefined;
  /** Initialize transport output only after access/usage gates pass. */
  prepareTransport: () => AgentEmit;
  /** Acquire a transport-specific replay guard only after all access gates pass. */
  beforeResolvePendingAction?: () => Promise<void>;
  /** Return false to abort before streaming (HTTP writes a 429 itself). */
  enforceUsageCap: (model: AIModel) => Promise<boolean>;
  /** Hook to stop the SSE keepalive when the client disconnects. */
  onBeforeStream?: (stopKeepalive: () => void) => void;
  /** Close out the transport (SSE emits "done" and ends the response). */
  finish?: () => void;
  /** Caller deadline. Aborting it cancels the turn like an external cancel. */
  signal?: AbortSignal;
}): Promise<void> {
  const { message } = body;
  const { conversationId } = buffer;
  const storedModel = buffer.getModel() as AIModel | undefined;

  // Stored model, else the user's per-request choice, else the org-level
  // prompt override, else the org default. Each candidate is filtered through
  // the org's key state, so on Cloud a managed org stays pinned to
  // GrowthBook's model while a BYOK org gets the one it picked — silently
  // discarding those picks was the bug. Also catches a stored model
  // disallowed mid-conversation by a downgrade.
  const { keySource, defaultAIModel } = await getAISettingsForOrg(
    context,
    false,
  );
  const overrideModel: AIModel | undefined =
    getAllowedAIModel("text", storedModel, keySource) ||
    getAllowedAIModel("text", body.model, keySource) ||
    getAllowedAIModel("text", dbOverrideModel, keySource);

  const resolvedModel = overrideModel || defaultAIModel;

  // Waits until here because the BYOK exemption is per provider, so it needs
  // the resolved model. Must stay above setSseHeaders: a 429 is JSON.
  if (!(await enforceUsageCap(resolvedModel))) {
    return;
  }

  const emit = prepareTransport();
  buffer.setModel(resolvedModel);

  const tools = config.buildTools(context, buffer, params, emit);

  const isFirstMessage = buffer.getMessages().length === 0;

  // Deterministic mutation-confirmation gate. If a prior turn parked a
  // pending mutation, act on the user's explicit decision before running
  // the model — the model is never relied upon to confirm or replay it.
  const pendingAction = buffer.getPendingAction();
  const decision =
    typeof body.confirmDecision === "string" ? body.confirmDecision : undefined;
  const actionId =
    typeof body.confirmActionId === "string" ? body.confirmActionId : undefined;
  const isConfirm =
    !!pendingAction && decision === "confirm" && actionId === pendingAction.id;
  const isCancel =
    !!pendingAction &&
    decision === "cancel" &&
    (!actionId || actionId === pendingAction.id);

  // Resolve a parked mutation, if any, BEFORE appending a superseding user
  // message — the replayed call/result pair must directly follow the prior
  // assistant turn. On confirm we dispatch the real call; on cancel or any
  // other message (a supersede) we record a "rejected" result. Either way
  // the model sees an ordinary tool result and continues, agnostic of the
  // gate. A cancel/supersede with a follow-up message lets the model react
  // to the rejection plus the new instruction in the same turn.
  if (pendingAction) {
    await beforeResolvePendingAction?.();
    // Re-checked here, not only when the model proposed it: the user can
    // navigate off the dashboard between the card appearing and clicking
    // Confirm, and the stored call would then write to an off-screen one.
    const offScreenNow = isConfirm
      ? offScreenDashboardWriteRejection({
          method: pendingAction.method,
          path: pendingAction.path,
          currentPage:
            config.currentPage?.(params) ??
            (typeof body.currentPage === "string" ? body.currentPage : null),
        })
      : undefined;
    await resolvePendingAction(
      context,
      buffer,
      pendingAction,
      emit,
      isConfirm && !offScreenNow,
      offScreenNow,
    );
    buffer.setPendingAction(undefined);
  }

  // A confirm/cancel decision is a control signal, not a chat message — we
  // don't persist a visible "Confirm"/"Cancel" user bubble for it. Any other
  // message (including one that supersedes a pending action) is a normal
  // user turn, appended after the parked action has been resolved.
  if (!isConfirm && !isCancel) {
    const datasourceHint =
      config.injectDatasourceHint && typeof body.datasourceId === "string"
        ? body.datasourceId
        : undefined;
    const skills = Array.from(new Set(body.skills ?? []));
    const mentions =
      config.resolveMentions && body.mentions?.length
        ? await config.resolveMentions(context, body.mentions, params)
        : body.mentions;
    appendUserMessage(
      buffer,
      message,
      body.currentPage,
      datasourceHint,
      mentions,
      skills,
    );
    const { resolveSkill } = config;
    if (resolveSkill) {
      const seeded = new Set<string>();
      const initial = isFirstMessage
        ? (config.initialSkills?.(params) ?? [])
        : [];
      for (const name of new Set([...initial, ...skills])) {
        // A leaf picked from the `/` menu arrives without the domain router the
        // model would have read on its way there, so its shared conventions
        // would be missing. Seed the router first, as the two-step flow does.
        const domain = name.split("/")[0];
        for (const target of domain === name ? [name] : [domain, name]) {
          if (seeded.has(target)) continue;
          seeded.add(target);
          seedSkillLoad(buffer, emit, target, (n) => resolveSkill(context, n));
        }
      }
    }
  }
  buffer.setStreaming(true);

  persistConversation(context.models.aiConversations, buffer).catch((err) => {
    logger.error(err, "Failed to persist user message");
  });

  const titlePromise: Promise<void> = isFirstMessage
    ? generateTitle(context, config, message, overrideModel, buffer, emit)
    : Promise.resolve();

  const abortController = new AbortController();
  activeStreamControllers.set(conversationId, abortController);
  let cancelledExternally = false;

  const markCancelledExternally = (): void => {
    cancelledExternally = true;
    abortController.abort();
  };
  signal?.addEventListener("abort", markCancelledExternally, { once: true });
  if (signal?.aborted) markCancelledExternally();

  const checkCancellation = async (): Promise<boolean> => {
    if (cancelledExternally) return true;
    const doc = await context.models.aiConversations.getById(conversationId);
    if (doc && !doc.isStreaming) {
      markCancelledExternally();
      return true;
    }
    return false;
  };

  const heartbeats = startStreamHeartbeats({
    conversations: context.models.aiConversations,
    conversationId,
    emit,
    onCancelled: markCancelledExternally,
  });

  // Continue the DB heartbeat so the result survives a disconnected client.
  onBeforeStream?.(heartbeats.stopSseKeepalive);

  try {
    // Inside the turn's heartbeats and cancellation, as a summary can take a while.
    const messagesForLLM = await compactedModelMessages(
      context,
      buffer,
      overrideModel,
      abortController.signal,
    );
    // The signal, not the stored flag: the save that marks this turn streaming may not have landed.
    if (abortController.signal.aborted) return;

    const stream = await streamingChatCompletion({
      context,
      system,
      messages: messagesForLLM,
      temperature: config.temperature,
      type: config.promptType,
      isDefaultPrompt: !orgAdditionalPrompt,
      overrideModel,
      tools,
      maxSteps: config.maxSteps,
      abortSignal: abortController.signal,
    });

    try {
      await processStream(
        stream.result,
        config,
        buffer,
        emit,
        abortController,
        () => {
          // A tool just parked a mutation for confirmation: stop the turn
          // deterministically so the model can't continue past the gate. The
          // pending state is persisted below and acted on next turn.
          if (buffer.getPendingAction()) {
            abortController.abort();
          }
          void (async () => {
            if (await checkCancellation()) return;
            await persistConversation(context.models.aiConversations, buffer);
          })().catch((err) => {
            logger.error(
              err,
              "Failed to persist intermediate conversation state",
            );
          });
        },
      );

      try {
        await stream.result.response;
        // The last step's request is the closest to what the next turn sends.
        const { inputTokens } = await stream.result.usage;
        if (inputTokens) buffer.setLastInputTokens(inputTokens);
      } catch {
        // Provider errors after stream close — already handled
      }
    } finally {
      await stream.completeAccounting();
    }

    await titlePromise;
  } finally {
    heartbeats.stopSseKeepalive();
    heartbeats.stopDbHeartbeat();
    signal?.removeEventListener("abort", markCancelledExternally);
    activeStreamControllers.delete(conversationId);

    try {
      config.onCleanup?.(conversationId);
    } catch {
      // ignore cleanup errors
    }

    buffer.setStreaming(false);

    if (!cancelledExternally) {
      await checkCancellation();
    }

    // Persist the final assistant/tool turn BEFORE closing the stream. The
    // client kicks off syncMessagesFromServer() the instant it sees the SSE
    // stream close, so MongoDB must already hold the final state. If we
    // persisted fire-and-forget after res.end() (as before), that GET could
    // race ahead of the write and return stale messages missing the just-
    // streamed reply — which then visibly disappeared until the next refresh.
    // persistConversation swallows its own errors, so this never throws.
    if (!cancelledExternally) {
      await persistConversation(context.models.aiConversations, buffer);
    }

    finish?.();
  }
}

export type RunAgentTurnResult =
  | {
      ok: true;
      conversationId: string;
      /** The assistant's final user-visible reply text (may be empty). */
      reply: string;
      /** A mutation the agent parked for confirmation, or null. */
      pendingAction: AIAgentPendingAction | null;
    }
  | { ok: false; message: string };

/** Minimal input for a headless turn — the non-HTTP analogue of the chat request body. */
export interface HeadlessTurnInput {
  message: string;
  conversationId: string;
  /** Optional page/context hint, surfaced to the model the same way the UI does. */
  currentPage?: string;
  /** Optional product-analytics datasource hint (only used by agents that opt in). */
  datasourceId?: string;
  /**
   * Resolve a parked mutation from a prior turn. `confirmDecision: "confirm"`
   * dispatches the stored call; "cancel" records a rejection. `message` is
   * typically empty for these control turns.
   */
  confirmActionId?: string;
  confirmDecision?: "confirm" | "cancel";
}

/**
 * Run a single agent turn to completion with no HTTP/SSE transport and return
 * the assistant's final reply as a string. Used by non-browser callers (e.g.
 * the Slack bot) that need the answer rather than a stream.
 *
 * The caller must build a permission-scoped `context` for the acting user
 * (e.g. via getContextForUserIdInOrg) — the agent's API calls run with exactly
 * that context's permissions, so a Slack user can't read anything they
 * couldn't read in the app.
 */
export async function runAgentTurnToCompletion<TParams>({
  context,
  config,
  input,
  beforeResolvePendingAction,
  signal,
}: {
  context: ReqContext;
  config: AgentConfig<TParams>;
  input: HeadlessTurnInput;
  beforeResolvePendingAction?: () => Promise<void>;
  signal?: AbortSignal;
}): Promise<RunAgentTurnResult> {
  // No explicit model choice: `model` is only ever a *candidate* passed through
  // getAllowedAIModel, so omitting it falls through to the org's default (the
  // same outcome as a UI client that doesn't pin one).
  const body = {
    message: input.message,
    conversationId: input.conversationId,
    ...(input.currentPage ? { currentPage: input.currentPage } : {}),
    ...(input.datasourceId ? { datasourceId: input.datasourceId } : {}),
    ...(input.confirmActionId
      ? { confirmActionId: input.confirmActionId }
      : {}),
    ...(input.confirmDecision
      ? { confirmDecision: input.confirmDecision }
      : {}),
  } as AgentRequestBody;

  config.onStreamStart?.(body.conversationId);

  try {
    await assertAIEnabled(context);
  } catch (e) {
    return { ok: false, message: getErrorMessage(e, "AI access denied") };
  }

  const params = config.parseParams(body);
  const {
    system,
    orgAdditionalPrompt,
    overrideModel: dbOverrideModel,
  } = await buildSystemPromptForRequest(context, config, params);
  const buffer = await loadOrInitConversation(
    context.models.aiConversations,
    body.conversationId,
    context.userId,
    config.agentType,
  );

  const previousMessageCount = buffer.getMessages().length;
  let streamError: string | null = null;
  const emit: AgentEmit = (event, data) => {
    if (event === "error") {
      const message =
        data && typeof data === "object" && "message" in data
          ? data.message
          : null;
      streamError =
        typeof message === "string"
          ? message
          : "The assistant could not complete this request.";
    }
    // Keep the streamed-at timestamp fresh so stale-stream detection matches
    // the HTTP path even without an SSE sink.
    buffer.touchStreamedAt();
  };

  // Re-checks the cap with the resolved model (the BYOK exemption is per
  // provider), mirroring the HTTP path's post-resolution check.
  let capFailure: RunAgentTurnResult | null = null;
  await executeAgentTurn({
    context,
    config,
    body,
    params,
    buffer,
    system,
    orgAdditionalPrompt,
    dbOverrideModel,
    prepareTransport: () => emit,
    beforeResolvePendingAction,
    signal,
    enforceUsageCap: async (model) => {
      try {
        await assertAIAccess(context, { model });
        return true;
      } catch (e) {
        capFailure = {
          ok: false,
          message: getErrorMessage(e, "AI access denied"),
        };
        return false;
      }
    },
  });
  if (capFailure) return capFailure;
  if (streamError) return { ok: false, message: streamError };

  return {
    ok: true,
    conversationId: buffer.conversationId,
    reply: extractFinalAssistantText(
      buffer.getMessages().slice(previousMessageCount),
    ),
    pendingAction: buffer.getPendingAction() ?? null,
  };
}

/**
 * Transport-agnostic core of a single agent turn, shared between the HTTP
 * handler and the headless runner. Transport coupling (SSE headers, `res.end`,
 * access-gate error responses) lives in the callers.
 */
function appendUserMessage(
  buffer: ConversationBuffer,
  message: string,
  currentPage?: string,
  datasourceHint?: string,
  mentions?: AIChatMention[],
  skills?: string[],
): void {
  const userMessage: AIChatMessage = {
    role: "user",
    id: randomUUID(),
    content: message,
    ts: Date.now(),
    // Trim and drop empties so we never persist whitespace-only context.
    ...(currentPage && currentPage.trim()
      ? { currentPage: currentPage.trim() }
      : {}),
    ...(datasourceHint && datasourceHint.trim()
      ? { datasourceHint: datasourceHint.trim() }
      : {}),
    ...(mentions && mentions.length ? { mentions } : {}),
    ...(skills && skills.length ? { skills } : {}),
  };
  buffer.appendMessages([userMessage]);
}

function seedSkillLoad(
  buffer: ConversationBuffer,
  emit: AgentEmit,
  name: string,
  resolveSkill: (name: string) => SkillLoadResult | undefined,
): void {
  const result = resolveSkill(name);
  if (!result) {
    logger.warn(`Ignoring unknown slash-command skill "${name}"`);
    return;
  }

  const toolCallId = randomUUID();
  const args = { name };

  emit("tool-call-input", {
    toolCallId,
    toolName: "loadSkill",
    input: serializeUnknownForSSE(args),
  });
  emit("tool-call-end", {
    toolName: "loadSkill",
    toolCallId,
    input: serializeUnknownForSSE(args),
    output: serializeUnknownForSSE(result),
  });

  buffer.appendMessages([
    {
      role: "assistant",
      id: randomUUID(),
      ts: Date.now(),
      content: [{ type: "tool-call", toolCallId, toolName: "loadSkill", args }],
    },
    {
      role: "tool",
      id: randomUUID(),
      ts: Date.now(),
      content: [
        {
          type: "tool-result",
          toolCallId,
          toolName: "loadSkill",
          result: stringifyToolResultForStorage(result),
        },
      ],
    },
  ]);
}

/**
 * Resolve a parked mutation into a real tool-call/result pair, then leave the
 * model to continue from it. The parked call was dropped from the transcript
 * when it was gated, so this is the only place the call ever lands in history.
 *
 * - `confirmed`: dispatch the exact stored call (no model involvement) and use
 *   the genuine API response as the tool result.
 * - otherwise (cancel, or a superseding message): record a "rejected" result
 *   so the model sees the user declined and can respond / adapt.
 *
 * In both cases we stream the call/result to the UI as a tool step and append
 * a synthetic assistant tool-call + tool-result pair, so the persisted
 * transcript stays valid and the model reads an ordinary tool result on the
 * turn that follows.
 */
async function resolvePendingAction(
  context: ReqContext,
  buffer: ConversationBuffer,
  pendingAction: AIAgentPendingAction,
  emit: AgentEmit,
  confirmed: boolean,
  rejection?: string,
): Promise<void> {
  const toolCallId = randomUUID();
  // Strip `confirm` from the body the model sees so it doesn't copy it into
  // follow-up calls and bypass the cost confirmation gate.
  const sanitizedBody =
    pendingAction.body && typeof pendingAction.body === "object"
      ? Object.fromEntries(
          Object.entries(pendingAction.body as Record<string, unknown>).filter(
            ([k]) => k !== "confirm",
          ),
        )
      : pendingAction.body;
  const args: Record<string, unknown> = {
    method: pendingAction.method,
    path: pendingAction.path,
    ...(pendingAction.query ? { query: pendingAction.query } : {}),
    ...(sanitizedBody !== undefined ? { body: sanitizedBody } : {}),
  };

  emit("tool-call-input", {
    toolCallId,
    toolName: "callApi",
    input: serializeUnknownForSSE(args),
  });

  let result: unknown;
  let isError = false;
  if (confirmed) {
    const dispatchInput: DispatchInput = {
      method: pendingAction.method,
      path: pendingAction.path,
      query: pendingAction.query,
      body: pendingAction.body,
    };
    // The replayed call's own ignoreWarnings/skip* flags apply. Setting them on
    // the shared context is safe: the replay runs before the model resumes, so
    // nothing else dispatches on it meanwhile.
    context.dispatchedRequest = {
      body: pendingAction.body,
      query: pendingAction.query,
    };
    try {
      const dispatched = await dispatchForAgent(context, dispatchInput);
      result = dispatched;
      isError = !(dispatched.status >= 200 && dispatched.status < 300);
    } finally {
      context.dispatchedRequest = null;
    }
  } else {
    // Not a tool error — a deliberate user decision, or a guard that no longer
    // holds. Phrased so the model treats it as a stop signal, not a retry.
    result = {
      status: "rejected",
      message:
        rejection ??
        "The user reviewed this change and chose not to run it. Do not retry " +
          "it; acknowledge and wait for their next instruction.",
    };
  }

  emit("tool-call-end", {
    toolName: "callApi",
    toolCallId,
    input: serializeUnknownForSSE(args),
    output: serializeUnknownForSSE(result),
  });

  buffer.appendMessages([
    {
      role: "assistant",
      id: randomUUID(),
      ts: Date.now(),
      content: [{ type: "tool-call", toolCallId, toolName: "callApi", args }],
    },
    {
      role: "tool",
      id: randomUUID(),
      ts: Date.now(),
      content: [
        {
          type: "tool-result",
          toolCallId,
          toolName: "callApi",
          result: stringifyToolResultForStorage(result),
          ...(isError ? { isError: true } : {}),
        },
      ],
    },
  ]);
}

// Long chats: older turns go to the model as a summary; the stored chat keeps them all.
async function compactedModelMessages(
  context: ReqContext,
  buffer: ConversationBuffer,
  overrideModel: AIModel | undefined,
  abortSignal: AbortSignal,
): Promise<ModelMessage[]> {
  const plan = planCompaction(
    buffer.getMessages(),
    buffer.getCompaction(),
    buffer.getLastInputTokens(),
    buffer.getCompactionFailedThrough(),
  );
  const { summary, skills, recent, old } = plan;
  // Only the dashboard builder runs calls in parallel, so only it stores results out of order.
  const builderOn = getBackendFeatureValue(
    "new-dashboard-builder",
    false,
    getTrustedOrgAttributes(context.org),
  );
  const withSummary = (
    text: string | undefined,
    loaded: string[],
    rest: AIChatMessage[],
  ) => [
    ...(text ? [summaryMessage(text, loaded)] : []),
    ...toModelMessages(builderOn ? pairToolResults(rest) : rest),
  ];
  if (!old.length) return withSummary(summary, skills, recent);
  try {
    const written = await simpleCompletion({
      context,
      instructions: SUMMARY_INSTRUCTIONS,
      prompt: summaryPrompt(summary, old),
      type: "chat-compaction",
      isDefaultPrompt: true,
      overrideModel,
      lowEffort: true,
      maxOutputTokens: 4_000,
      rejectCutOff: true,
      abortSignal,
    });
    if (!written.trim()) throw new Error("Empty summary");
    const next = nextCompaction(plan, written.trim());
    await context.models.aiConversations.updateById(buffer.conversationId, {
      compaction: next,
    });
    buffer.setCompaction(next);
    buffer.setCompactionFailedThrough(null);
    // Stale until this turn's first step reports, so don't fold again on it.
    buffer.setLastInputTokens(0);
    return withSummary(next.summary, next.skills ?? [], recent);
  } catch (err) {
    logger.warn(err, "Conversation compaction failed; sending it uncompacted");
    // A Stop isn't the summary failing.
    if (!abortSignal.aborted) {
      buffer.setCompactionFailedThrough(old[old.length - 1].id);
    }
    return withSummary(summary, skills, [...old, ...recent]);
  }
}

async function generateTitle<TParams>(
  context: ReqContext,
  config: AgentConfig<TParams>,
  message: string,
  overrideModel: AIModel | undefined,
  buffer: ConversationBuffer,
  emit: AgentEmit,
): Promise<void> {
  try {
    const raw = await simpleCompletion({
      context,
      instructions:
        "You are a title generator. Respond with ONLY a 3-6 word title for the user's data analytics request. Output nothing else — no explanation, no punctuation wrapping, no markdown.",
      prompt: message,
      temperature: 0.3,
      type: config.promptType,
      isDefaultPrompt: true,
      overrideModel,
    });
    const firstLine =
      raw
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0) ?? "";
    const trimmedTitle = firstLine
      .replace(/^["'`#*_\s]+|["'`#*_\s]+$/g, "")
      .slice(0, 100);
    if (trimmedTitle) {
      buffer.updateTitle(trimmedTitle);
      emit("conversation-title", { title: trimmedTitle });
    }
  } catch {
    // Title generation is non-critical; leave "New Chat"
  }
}

function debugNonTextPart(
  part: AgentStreamPart,
  conversationId: string,
  promptType: AIPromptType,
): void {
  if (part.type === "text-delta" || part.type === "reasoning-delta") return;

  logger.debug(`[AI agent stream] part.type=${part.type}`, {
    conversationId,
    promptType,
    part: JSON.stringify(part),
  });
}

async function processStream<TParams>(
  stream: Awaited<ReturnType<typeof streamingChatCompletion>>["result"],
  config: AgentConfig<TParams>,
  buffer: ConversationBuffer,
  emit: AgentEmit,
  abortController: AbortController,
  onStepPersist?: () => void,
): Promise<void> {
  const processor = new StreamProcessor(
    buffer,
    emit,
    abortController,
    config.maxConsecutiveToolErrors,
    onStepPersist,
    new Set(config.terminalToolNames),
  );

  try {
    for await (const part of stream.fullStream) {
      if (processor.isAborted) break;
      debugNonTextPart(part, buffer.conversationId, config.promptType);

      switch (part.type) {
        case "text-delta":
          processor.handleTextDelta(part);
          break;
        case "tool-input-start":
          processor.handleToolInputStart(part);
          break;
        case "tool-input-delta":
          processor.handleToolInputDelta(part);
          break;
        case "tool-call":
          processor.handleToolCall(part);
          break;
        case "tool-result":
          processor.handleToolResult(part);
          break;
        case "tool-error":
          processor.handleToolError(part);
          break;
        case "reasoning-delta":
          emit("reasoning-delta", { text: part.text });
          break;
        case "error": {
          logger.error(
            {
              err: (part as ErrorPart).error,
              conversationId: buffer.conversationId,
              promptType: config.promptType,
            },
            "AI agent model stream failed",
          );
          emit("error", { message: PUBLIC_STREAM_ERROR });
          processor.setError(PUBLIC_STREAM_ERROR);
          break;
        }
        case "file":
        case "tool-approval-request":
        case "source":
        case "text-start":
        case "text-end":
        case "reasoning-start":
        case "reasoning-end":
        case "tool-input-end":
        case "finish":
        case "raw":
        case "tool-output-denied":
        case "start-step":
        case "finish-step":
        case "start":
        case "abort":
        default:
          break;
      }

      config.onLLMEvent?.(part, emit);
    }
  } catch (err) {
    if (!processor.isAborted && !abortController.signal.aborted) {
      logger.error(
        {
          err,
          conversationId: buffer.conversationId,
          promptType: config.promptType,
        },
        "AI agent stream processing failed",
      );
      emit("error", { message: PUBLIC_STREAM_ERROR });
      processor.setError(PUBLIC_STREAM_ERROR);
    }
  }

  processor.flush();
}

function extractFinalAssistantText(messages: AIChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m && m.role === "assistant") {
      const text = getMessageText(m).trim();
      if (text) return text;
    }
  }
  return "";
}
