import { useCallback, useEffect, useRef, useState } from "react";
import type { AIChatMention } from "shared/ai-chat";
import { useAISettings } from "@/hooks/useOrgSettings";
import { useAIChat } from "@/enterprise/hooks/useAIChat";
import { useAgentInteractionPrompts } from "@/enterprise/hooks/useAgentInteractionPrompts";
import { useAutoScroll } from "@/enterprise/components/AIChat/useAutoScroll";

// A page's own assistant conversation: everything AssistantRail needs, plus what the page reads.
export function useAssistantChat({
  endpoint,
  conversationStorageKey,
  body,
  onChange,
}: {
  // Its chat route; the conversation and cancel routes hang off it.
  endpoint: string;
  // Where the conversation id is kept across reloads; without one, each mount starts fresh.
  conversationStorageKey?: string;
  // The page's own request fields, read at each send.
  body: () => Record<string, unknown>;
  // A finished call or reply may have changed what the page shows.
  onChange?: () => void;
}) {
  const bodyRef = useRef(body);
  const changed = useRef(onChange);
  useEffect(() => {
    bodyRef.current = body;
    changed.current = onChange;
  }, [body, onChange]);
  const { defaultAIModel } = useAISettings();

  // A call the agent parked for approval, such as a query over the cost limit.
  const {
    confirmPrompt,
    handleSSEEvent,
    syncFromConversation,
    takePendingDecision,
    resolveOnUserMessage,
    resolveConfirm,
  } = useAgentInteractionPrompts();

  const pendingMentionsRef = useRef<AIChatMention[]>([]);
  const buildRequestBody = useCallback(
    (message: string, conversationId: string) => {
      const mentions = pendingMentionsRef.current;
      pendingMentionsRef.current = [];
      return {
        message,
        conversationId,
        ...bodyRef.current(),
        model: defaultAIModel,
        ...(mentions.length ? { mentions } : {}),
        ...(takePendingDecision() ?? {}),
      };
    },
    [defaultAIModel, takePendingDecision],
  );

  const {
    messages,
    activeTurnItems,
    displayedTextMap,
    sendMessage,
    cancelGeneration,
    newChat,
    loadConversation,
    loading,
    isLoadingConversation,
    isLocalStream,
    error,
    input,
    setInput,
    conversationId,
  } = useAIChat({
    endpoint,
    buildRequestBody,
    conversationStorageKey,
    getConversationEndpoint: (cid) => `${endpoint}/${cid}`,
    getCancelEndpoint: (cid) => `${endpoint}/${cid}/cancel`,
    onSSEEvent: (event) => {
      handleSSEEvent(event);
      // Any finished call may have changed the page; refetching is cheap.
      if (event.type === "tool-call-end") changed.current?.();
    },
    // A parked call survives a reload.
    onConversationLoaded: syncFromConversation,
    loadAfterRemoteRun: true,
  });

  const { scrollContainerRef, messagesEndRef, handleScroll, resumeAutoScroll } =
    useAutoScroll({
      messages,
      activeTurnItems,
      displayedTextMap,
      conversationId,
    });

  const send = useCallback(
    (text: string, mentions: AIChatMention[] = []) => {
      if (!text.trim()) return;
      // Typing instead of answering the card drops the parked call.
      resolveOnUserMessage();
      pendingMentionsRef.current = mentions;
      resumeAutoScroll();
      sendMessage(text, { mentions });
    },
    [resolveOnUserMessage, resumeAutoScroll, sendMessage],
  );

  const decide = useCallback(
    (decision: "confirm" | "cancel") => {
      if (loading || !resolveConfirm(decision)) return;
      resumeAutoScroll();
      // A control signal for the server, not something the user said.
      sendMessage(decision === "confirm" ? "Confirm" : "Cancel", {
        suppressUserMessage: true,
      });
    },
    [loading, resolveConfirm, resumeAutoScroll, sendMessage],
  );

  // A reply that finished while this tab was polling still needs its last changes.
  const wasLoading = useRef(false);
  useEffect(() => {
    if (wasLoading.current && !loading) changed.current?.();
    wasLoading.current = loading;
  }, [loading]);

  // The stored conversation has been read, so `loading` now tells of a run already going.
  const [loadStarted, setLoadStarted] = useState(false);
  if (isLoadingConversation && !loadStarted) setLoadStarted(true);
  // A message sent before that read returned leaves it marked loading for good.
  const [sent, setSent] = useState(false);
  if (loadStarted && loading && !sent) setSent(true);

  return {
    send,
    // Drops this conversation and starts an empty one.
    newChat,
    conversationId,
    loadConversation,
    loading,
    ready: loadStarted && (!isLoadingConversation || sent),
    activeTurnItems,
    // Spread onto AssistantRail, which also needs the page's name, adapter and modes.
    rail: {
      messages,
      activeTurnItems,
      displayedTextMap,
      loading,
      isLocalStream,
      error,
      input,
      setInput,
      onSend: send,
      confirmPrompt,
      onDecide: decide,
      onCancel: cancelGeneration,
      scrollContainerRef,
      messagesEndRef,
      onScroll: handleScroll,
    },
  };
}
