import { useCallback, useEffect, useMemo, useRef } from "react";
import { useRouter } from "next/router";
import { useSWRConfig } from "swr";
import { getMessageText } from "shared/ai-chat";
import track from "@/services/track";
import { suggestedReplyFromOptions } from "@/enterprise/components/AIChat/Composer/useAutocomplete";
import { useUser } from "@/services/UserContext";
import { useAuth } from "@/services/auth";
import useOrgSettings, { useAISettings } from "@/hooks/useOrgSettings";
import { useAIChat } from "@/enterprise/hooks/useAIChat";
import { useDefaultDataSourceId } from "@/enterprise/components/ProductAnalytics/ExplorerContext";
import { useCollapsibleActiveTurnItems } from "@/enterprise/components/AIChat/useCollapsibleActiveTurnItems";
import { useAutoScroll } from "@/enterprise/components/AIChat/useAutoScroll";
import { useRatchetedMinHeight } from "@/enterprise/components/AIChat/useRatchetedMinHeight";
import { useChatFeedback } from "@/enterprise/components/AIChat/useChatFeedback";
import { chartDataFromRecord } from "@/enterprise/components/ProductAnalytics/AIChat/ExplorationBubble";
import type {
  ChatComposerHandle,
  ComposerSubmission,
} from "@/enterprise/components/AIChat/Composer/ChatComposer";
import { useMetricMentionItems } from "@/enterprise/components/AIChat/Composer/useMetricMentionItems";
import { useSkillMenuItems } from "@/enterprise/components/AIChat/Composer/useSkillCommandItems";
import { useAgentInteractionPrompts } from "@/enterprise/hooks/useAgentInteractionPrompts";
import { interactionContextTextId } from "./agentMessageUtils";
import type { AskUserOption } from "./AskUserCard";
import { useAgentPanel } from "./AgentPanelContext";
import { dashboardWriteFromEvent } from "./dashboardWrite";
import type { useAiAssistantLimit } from "./useAiAssistantLimit";

// Scoped per org and user below: conversation ids are unique across the whole
// collection but only readable by their owner, so a stale id from another org
// or account would make the next send collide on insert.
const STORAGE_KEY = "growthbook.agent.conversationId";

export const CALL_API_LABEL = "Calling GrowthBook API…";
const ASK_USER_LABEL = "Asking you a question…";
const LOAD_SKILL_LABEL = "Loading skill…";
const WAIT_LABEL = "Waiting…";

export const TOOL_STATUS_LABELS: Record<string, string> = {
  callApi: CALL_API_LABEL,
  askUser: ASK_USER_LABEL,
  loadSkill: LOAD_SKILL_LABEL,
  wait: WAIT_LABEL,
};

const TOOL_PREPARING_LABELS: Record<string, string> = {
  callApi: "Putting together an API request…",
};

export type AiAssistantLimit = ReturnType<typeof useAiAssistantLimit>;

export type AgentConversationState = ReturnType<typeof useAgentConversation>;

/**
 * The generic GrowthBook agent's chat, for a panel to render with
 * AgentConversation and AgentComposer. Reuses the existing `useAIChat` hook
 * (the same one PA Explorer uses) configured for the `/agent/chat` endpoint
 * family.
 *
 * The active turn renders streaming text/tool items inline. Whenever a new
 * item arrives the previous one is treated as superseded — once complete it
 * fades into the "Completed N steps" drawer. The most recent text bubble
 * therefore reads as the working answer until the model speaks again. When
 * the turn ends, the last plain-text message becomes the persisted reply.
 */
export function useAgentConversation({
  open,
  scrollEnabled,
  limit,
}: {
  open: boolean;
  /** Whether the scroll container exists; the listeners start once it does. */
  scrollEnabled: boolean;
  /** Where there's a daily limit: at it, past conversations stay readable. */
  limit?: AiAssistantLimit;
}) {
  const limitReached = limit?.limitReached ?? false;
  const resetsAt = limit?.resetsAt ?? null;
  const refreshUsage = limit?.refreshUsage;
  const composerRef = useRef<ChatComposerHandle>(null);
  const { userId, organization } = useUser();
  // Preserves each tool-detail disclosure's open/closed state across the
  // active-turn → persisted-message remount so it doesn't snap shut mid-turn.
  const toolDetailsOpenRef = useRef<Record<string, boolean>>({});
  const stepsExpandedRef = useRef(false);
  const router = useRouter();
  const { defaultAIModel } = useAISettings();
  const { aiAutocompleteEnabled = true } = useOrgSettings();
  // Read latest pathname inside the callback (not at render) so the URL
  // captured matches where the user is when they hit send, not where they
  // were when the panel rendered.
  const routerRef = useRef(router);
  routerRef.current = router;
  // The general agent runs site-wide (outside the PA ExplorerProvider), so we
  // read the user's last-selected product-analytics datasource from the shared
  // localStorage-backed hook. Captured in a ref and read at send time (like the
  // router path) so buildRequestBody stays stable and reflects the latest value.
  const datasourceId = useDefaultDataSourceId();
  const datasourceIdRef = useRef(datasourceId);
  datasourceIdRef.current = datasourceId;
  const {
    askPrompt,
    confirmPrompt,
    handleSSEEvent,
    syncFromConversation,
    takePendingDecision,
    resolveOnUserMessage,
    resolveAsk,
    resolveConfirm,
    reset: resetTransientState,
  } = useAgentInteractionPrompts();
  const pendingSubmissionRef = useRef<ComposerSubmission>({
    text: "",
    mentions: [],
    skills: [],
  });

  const { items: mentionItems, ready: mentionItemsReady } =
    useMetricMentionItems();
  const skillItems = useSkillMenuItems();

  const {
    feedbackMap,
    handleFeedbackSubmit,
    loadFeedbackFromConversation,
    clearFeedback,
    conversationIdRef: feedbackConversationIdRef,
  } = useChatFeedback("/agent/chat");

  const { mutate } = useSWRConfig();
  const { orgId } = useAuth();
  const { pageMessages, pageMessageSent, noteDashboardWrite } = useAgentPanel();

  /**
   * Every cached dashboard in THIS org is stale once the agent has written one.
   * useApi keys are `<orgId>::<path>`, so the prefix keeps orgs the user visited
   * earlier in the session out of the revalidation.
   */
  const mutateDashboards = useCallback(
    () =>
      mutate(
        (key) =>
          typeof key === "string" && key.startsWith(`${orgId}::/dashboards`),
      ),
    [mutate, orgId],
  );

  /**
   * A dashboard write only needs the caches dropped: the PUT already ran the
   * charts it affected (and a metadata-only edit has none to run), so calling
   * the refresh endpoint here would re-run those warehouse queries.
   */
  const handleDashboardWrite = useCallback(
    (event: { type: string; data: Record<string, unknown> }) => {
      if (!dashboardWriteFromEvent(event)) return;
      void mutateDashboards();
      noteDashboardWrite();
    },
    [mutateDashboards, noteDashboardWrite],
  );

  const handleAgentSSEEvent = useCallback(
    (event: { type: string; data: Record<string, unknown> }) => {
      handleSSEEvent(event);
      handleDashboardWrite(event);
    },
    [handleSSEEvent, handleDashboardWrite],
  );

  const buildRequestBody = useCallback(
    (message: string, cid: string) => {
      // router.asPath is the path + search (no host); cap to match the
      // back-end validator (z.string().max(2048)).
      const path = (routerRef.current?.asPath ?? "").slice(0, 2048);
      const dsId = datasourceIdRef.current;
      const decision = takePendingDecision();
      const { mentions, skills } = pendingSubmissionRef.current;
      pendingSubmissionRef.current = { text: "", mentions: [], skills: [] };
      return {
        message,
        conversationId: cid,
        ...(path ? { currentPage: path } : {}),
        ...(dsId ? { datasourceId: dsId } : {}),
        ...(mentions.length ? { mentions } : {}),
        ...(skills.length ? { skills } : {}),
        ...(decision ?? {}),
      };
    },
    [takePendingDecision],
  );

  // On load, hydrate both the parked confirmation prompt and any persisted
  // message feedback from the same raw conversation payload.
  const handleConversationLoaded = useCallback(
    (data: unknown) => {
      syncFromConversation(data);
      loadFeedbackFromConversation(data);
      // Switching conversations aborts the live stream while the server keeps
      // going, so a dashboard write can land with nobody listening for its
      // event. Resyncing a conversation is the first moment we could have
      // missed one, so drop the caches then too.
      void mutateDashboards();
    },
    [syncFromConversation, loadFeedbackFromConversation, mutateDashboards],
  );

  const {
    messages,
    activeTurnItems,
    displayedTextMap,
    sendMessage,
    cancelGeneration,
    newChat,
    loadConversation,
    conversationId,
    loading,
    isLoadingConversation,
    isLocalStream,
    waitingForNextStep,
    error,
    input,
    setInput,
  } = useAIChat({
    endpoint: "/agent/chat",
    buildRequestBody,
    toolStatusLabels: TOOL_STATUS_LABELS,
    toolPreparingLabels: TOOL_PREPARING_LABELS,
    pauseIncompleteMarkdownLinks: true,
    getConversationEndpoint: (cid) => `/agent/chat/${cid}`,
    getCancelEndpoint: (cid) => `/agent/chat/${cid}/cancel`,
    onSSEEvent: handleAgentSSEEvent,
    onConversationLoaded: handleConversationLoaded,
    conversationStorageKey: `${STORAGE_KEY}:${organization.id}:${userId}`,
    // Each answer adds to the usage, and a failed send may be the limit (429).
    onMessageComplete: (info) => {
      refreshUsage?.();
      track("AI Assistant Response Completed", {
        model: defaultAIModel,
        durationMs: info.durationMs,
        toolCallCount: info.toolCallCount,
      });
    },
    onMessageCancelled: (info) => {
      track("AI Assistant Generation Cancelled", {
        model: defaultAIModel,
        durationMs: info.durationMs,
      });
    },
    onMessageError: (info) => {
      refreshUsage?.();
      track("AI Assistant Error", {
        errorType: info.errorType,
        httpStatus: info.httpStatus,
      });
    },
  });

  // Keep the feedback hook's ref in sync with the current conversation id.
  // The ref is only read inside event handlers, never during render.
  feedbackConversationIdRef.current = conversationId;

  // An empty draft offers the assistant's likeliest option word for word, no
  // model call: a pending askUser prompt's recommended (else first) option,
  // or the "(recommended)" item when the last message ended on a plain list.
  const suggestedReply = useMemo(() => {
    if (loading) return undefined;
    if (askPrompt && !askPrompt.resolved) {
      const pick =
        askPrompt.options.find((o) => o.recommended) ?? askPrompt.options[0];
      return pick
        ? { key: `ask-${askPrompt.seq}`, text: pick.label }
        : undefined;
    }
    const last = messages[messages.length - 1];
    if (last?.role !== "assistant" || last.isError) return undefined;
    // No options: an empty text still carries the key, so the composer can
    // ask the model for a reply to this message.
    return {
      key: last.id,
      text: suggestedReplyFromOptions(getMessageText(last)) ?? "",
    };
  }, [askPrompt, messages, loading]);

  const { scrollContainerRef, handleScroll, resumeAutoScroll } = useAutoScroll({
    messages,
    activeTurnItems,
    displayedTextMap,
    conversationId,
    enabled: scrollEnabled,
  });

  const { ref: activeTurnRef, minHeight: activeTurnMinHeight } =
    useRatchetedMinHeight(loading);

  const awaitingAnswer =
    (askPrompt !== null && !askPrompt.resolved) ||
    (confirmPrompt !== null && !confirmPrompt.resolved);
  const contextTextId = interactionContextTextId(
    activeTurnItems,
    awaitingAnswer,
  );
  const { collapsedItems, visibleItems, fadingTextIds } =
    useCollapsibleActiveTurnItems(activeTurnItems, displayedTextMap, {
      fadeSupersededText: true,
      isPinned: (item) =>
        item.id === contextTextId ||
        (item.kind === "tool-status" &&
          item.status === "done" &&
          !!item.toolResultData &&
          chartDataFromRecord(item.toolResultData) !== null),
    });

  // Focus the composer after a short delay so any layout transition settles
  // first. Used on new chat, conversation select, and turn end — opening the
  // panel remounts the composer, so that case is its own `autoFocus`.
  const focusInput = useCallback((delay = 100) => {
    window.setTimeout(() => composerRef.current?.focus(), delay);
  }, []);

  // Re-focus the input when a turn finishes (loading true → false) so the user
  // can immediately type a follow-up. The composer is read-only while loading,
  // so focus only takes once it re-enables.
  const prevLoadingRef = useRef(false);
  useEffect(() => {
    if (open && prevLoadingRef.current && !loading) {
      focusInput(0);
    }
    prevLoadingRef.current = loading;
  }, [loading, open, focusInput]);

  const trackMessageSent = useCallback(() => {
    track("AI Assistant Message Sent", {
      model: defaultAIModel,
      messageCount: messages.length,
      isFirstMessage: messages.length === 0,
    });
  }, [defaultAIModel, messages.length]);

  const handleStepsToggle = useCallback((expanded: boolean) => {
    stepsExpandedRef.current = expanded;
  }, []);

  const handleSend = useCallback(
    (
      submission: ComposerSubmission = {
        text: input,
        mentions: [],
        skills: [],
      },
    ) => {
      const text = submission.text.trim();
      if (!text || loading || limitReached) return;
      stepsExpandedRef.current = false;
      pendingSubmissionRef.current = submission;
      resolveOnUserMessage();
      resumeAutoScroll();
      trackMessageSent();
      sendMessage(text, {
        mentions: submission.mentions,
        skills: submission.skills,
      });
    },
    [
      input,
      loading,
      limitReached,
      sendMessage,
      resolveOnUserMessage,
      resumeAutoScroll,
      trackMessageSent,
    ],
  );

  // A page's message goes out once the conversation has loaded and no reply is in progress.
  // Sent over a card still waiting for an answer, it would decline what the card asks.
  const pageMessage = pageMessages[0];
  // The panel re-renders as it opens, before a send's own state lands; one queue sends its head once.
  const sentFrom = useRef<string[] | null>(null);
  useEffect(() => {
    if (
      !pageMessage ||
      !open ||
      loading ||
      isLoadingConversation ||
      limitReached ||
      awaitingAnswer ||
      sentFrom.current === pageMessages
    )
      return;
    sentFrom.current = pageMessages;
    handleSend({ text: pageMessage, mentions: [], skills: [] });
    pageMessageSent();
  }, [
    pageMessages,
    pageMessage,
    open,
    loading,
    isLoadingConversation,
    limitReached,
    awaitingAnswer,
    handleSend,
    pageMessageSent,
  ]);

  const handleStarterPrompt = useCallback(
    (prompt: string) => {
      setInput(prompt);
      focusInput(0);
    },
    [focusInput, setInput],
  );

  const handleAskOption = useCallback(
    (option: AskUserOption) => {
      if (loading || !resolveAsk()) return;
      resumeAutoScroll();
      trackMessageSent();
      sendMessage(option.label);
    },
    [resolveAsk, sendMessage, loading, resumeAutoScroll, trackMessageSent],
  );

  const handleConfirmAction = useCallback(
    (decision: "confirm" | "cancel") => {
      if (loading || !resolveConfirm(decision)) return;
      resumeAutoScroll();
      // The decision is a control signal — don't render it as a user bubble.
      trackMessageSent();
      sendMessage(decision === "confirm" ? "Confirm" : "Cancel", {
        suppressUserMessage: true,
      });
    },
    [resolveConfirm, sendMessage, loading, resumeAutoScroll, trackMessageSent],
  );

  const handleNewChat = useCallback(() => {
    track("AI Assistant New Conversation", {
      previousConversationMessageCount: messages.length,
    });
    stepsExpandedRef.current = false;
    newChat();
    resetTransientState();
    clearFeedback();
    focusInput();
  }, [
    messages.length,
    newChat,
    resetTransientState,
    clearFeedback,
    focusInput,
  ]);

  const handleSelectConversation = useCallback(
    (id: string) => {
      track("AI Assistant Load Conversation");
      stepsExpandedRef.current = false;
      void loadConversation(id);
      resetTransientState();
      focusInput();
    },
    [loadConversation, resetTransientState, focusInput],
  );

  return {
    messages,
    activeTurnItems,
    displayedTextMap,
    conversationId,
    loading,
    isLoadingConversation,
    isLocalStream,
    waitingForNextStep,
    error,
    input,
    setInput,
    askPrompt,
    confirmPrompt,
    heldPageMessage: awaitingAnswer ? (pageMessage ?? null) : null,
    feedbackMap,
    handleFeedbackSubmit,
    toolDetailsOpenRef,
    stepsExpandedRef,
    handleStepsToggle,
    collapsedItems,
    visibleItems,
    fadingTextIds,
    contextTextId,
    activeTurnRef,
    activeTurnMinHeight,
    scrollContainerRef,
    handleScroll,
    composerRef,
    mentionItems,
    mentionItemsReady,
    skillItems,
    aiAutocompleteEnabled,
    suggestedReply,
    limitReached,
    resetsAt,
    cancelGeneration,
    handleSend,
    handleStarterPrompt,
    handleAskOption,
    handleConfirmAction,
    handleNewChat,
    handleSelectConversation,
  };
}
