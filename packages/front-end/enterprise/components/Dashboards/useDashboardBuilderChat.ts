import { useCallback, useEffect, useRef, useState } from "react";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import type { AIChatMention } from "shared/ai-chat";
import type { AppFeatures } from "shared/types/app-features";
import { useUser } from "@/services/UserContext";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useAISettings } from "@/hooks/useOrgSettings";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { useAIChat } from "@/enterprise/hooks/useAIChat";
import { useAgentInteractionPrompts } from "@/enterprise/hooks/useAgentInteractionPrompts";
import { useAutoScroll } from "@/enterprise/components/AIChat/useAutoScroll";
import { useMetricMentionItems } from "@/enterprise/components/AIChat/Composer/useMetricMentionItems";
import { useDefaultDataSourceId } from "@/enterprise/components/ProductAnalytics/ExplorerContext";
import type { BuilderMode } from "./DashboardBuilderRail";
import { takeDashboardBuilderHandoff } from "./dashboardBuilderHandoff";

// Whether the AI builder can run here: the flag, the plan and the org's AI setting.
export function useDashboardBuilderEnabled() {
  const builderOn = useFeatureIsOn<AppFeatures>("new-dashboard-builder");
  const { hasCommercialFeature } = useUser();
  const { aiEnabled } = useAISettings();
  return (
    builderOn &&
    hasCommercialFeature("product-analytics-dashboards") &&
    hasCommercialFeature("ai-suggestions") &&
    aiEnabled
  );
}

// The dashboard's one AI conversation: everything the rail needs, plus what the page reads.
// Where a dashboard's conversation id is kept; "new" is the planning chat before one exists.
// `owner` is the org and user: a conversation is readable only by the one who started it.
export const builderChatKey = (dashboardId: string | null, owner: string) =>
  `dashboard-builder-chat:${dashboardId ?? "new"}:${owner}`;

export function useBuilderChatOwner() {
  const { organization, userId } = useUser();
  return `${organization.id}:${userId}`;
}

export function useDashboardBuilderChat(
  // Null while planning a dashboard that does not exist yet: read-only, on `planningDatasourceId`.
  dashboardId: string | null,
  onDraftChange: () => void,
  planningDatasourceId?: string,
) {
  const changed = useRef(onDraftChange);
  useEffect(() => {
    changed.current = onDraftChange;
  }, [onDraftChange]);
  const { defaultAIModel } = useAISettings();
  const owner = useBuilderChatOwner();
  const { getDatasourceById } = useDefinitions();
  const [handoff] = useState(() =>
    dashboardId ? takeDashboardBuilderHandoff(dashboardId) : null,
  );
  const handoffSent = useRef(false);
  const [mode, setMode] = useState<BuilderMode>(handoff?.mode ?? "build");
  const explorerDatasourceId = useDefaultDataSourceId() ?? "";
  // Kept per dashboard so a reload keeps building from the same Data Source.
  const [savedDatasourceId, setDatasourceId] = useLocalStorage<string>(
    `dashboard-builder-datasource:${dashboardId ?? "new"}`,
    handoff?.datasourceId || explorerDatasourceId,
  );
  useEffect(() => {
    if (handoff?.datasourceId) setDatasourceId(handoff.datasourceId);
  }, [handoff, setDatasourceId]);
  const datasourceId = planningDatasourceId ?? savedDatasourceId;
  const datasourceName = getDatasourceById(datasourceId)?.name ?? "";
  const { items: mentionItems, ready: mentionItemsReady } =
    useMetricMentionItems(datasourceId);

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
  const modeRef = useRef(mode);
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  const buildRequestBody = useCallback(
    (message: string, conversationId: string) => {
      const mentions = pendingMentionsRef.current;
      pendingMentionsRef.current = [];
      return {
        message,
        conversationId,
        ...(dashboardId ? { dashboardId } : {}),
        datasourceId,
        mode: modeRef.current,
        model: defaultAIModel,
        ...(mentions.length ? { mentions } : {}),
        ...(takePendingDecision() ?? {}),
      };
    },
    [dashboardId, datasourceId, defaultAIModel, takePendingDecision],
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
    endpoint: "/dashboards/chat",
    buildRequestBody,
    conversationStorageKey: builderChatKey(dashboardId, owner),
    getConversationEndpoint: (cid) => `/dashboards/chat/${cid}`,
    getCancelEndpoint: (cid) => `/dashboards/chat/${cid}/cancel`,
    onSSEEvent: (event) => {
      handleSSEEvent(event);
      // Any finished call may have changed the draft; refetching is cheap.
      if (event.type === "tool-call-end") changed.current();
    },
    // A parked call survives a reload.
    onConversationLoaded: syncFromConversation,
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

  useEffect(() => {
    if (!handoff || handoffSent.current) return;
    handoffSent.current = true;
    send(handoff.text, handoff.mentions);
  }, [handoff, send]);

  // A build that finished while this tab was polling still needs its last blocks.
  const wasLoading = useRef(false);
  useEffect(() => {
    if (wasLoading.current && !loading) changed.current();
    wasLoading.current = loading;
  }, [loading]);

  // The stored conversation has been read, so `loading` now tells of a run already going.
  const [loadStarted, setLoadStarted] = useState(false);
  if (isLoadingConversation && !loadStarted) setLoadStarted(true);
  // A message sent before that read returned leaves it marked loading for good.
  const [sent, setSent] = useState(false);
  if (loadStarted && loading && !sent) setSent(true);

  return {
    mode,
    datasourceName,
    send,
    // Drops this conversation and starts an empty one.
    newChat,
    conversationId,
    loadConversation,
    loading,
    ready: loadStarted && (!isLoadingConversation || sent),
    activeTurnItems,
    // Spread onto DashboardBuilderRail, which also needs a title and onClose.
    rail: {
      datasourceName,
      messages,
      activeTurnItems,
      displayedTextMap,
      loading,
      isLocalStream,
      error,
      mode,
      setMode,
      input,
      setInput,
      onSend: send,
      mentionItems,
      mentionItemsReady,
      confirmPrompt,
      onDecide: decide,
      onCancel: cancelGeneration,
      scrollContainerRef,
      messagesEndRef,
      onScroll: handleScroll,
    },
  };
}
