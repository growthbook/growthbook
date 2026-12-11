import { useEffect, useRef, useState } from "react";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import type { AppFeatures } from "shared/types/app-features";
import { useUser } from "@/services/UserContext";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useAISettings } from "@/hooks/useOrgSettings";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { useAssistantChat } from "@/enterprise/components/AIChat/useAssistantChat";
import { useMetricMentionItems } from "@/enterprise/components/AIChat/Composer/useMetricMentionItems";
import { useDefaultDataSourceId } from "@/enterprise/components/ProductAnalytics/ExplorerContext";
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

// Where a dashboard's conversation id is kept.
// `owner` is the org and user: a conversation is readable only by the one who started it.
export const builderChatKey = (dashboardId: string, owner: string) =>
  `dashboard-builder-chat:${dashboardId}:${owner}`;

export function useBuilderChatOwner() {
  const { organization, userId } = useUser();
  return `${organization.id}:${userId}`;
}

// The dashboard's one AI conversation: everything the rail needs, plus what the page reads.
export function useDashboardBuilderChat(
  // Null while planning a dashboard that does not exist yet: read-only, on `planningDatasourceId`.
  dashboardId: string | null,
  onDraftChange: () => void,
  planningDatasourceId?: string,
  // Ask: a saved dashboard being viewed, where only filters change without the user's approval.
  mode?: "ask" | "build",
) {
  const owner = useBuilderChatOwner();
  const { getDatasourceById } = useDefinitions();
  const [handoff] = useState(() =>
    dashboardId ? takeDashboardBuilderHandoff(dashboardId) : null,
  );
  const handoffSent = useRef(false);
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

  const chat = useAssistantChat({
    endpoint: "/dashboards/chat",
    // A planning chat starts fresh on each visit; earlier ones open from the chat menu.
    conversationStorageKey: dashboardId
      ? builderChatKey(dashboardId, owner)
      : undefined,
    body: () => ({
      ...(dashboardId ? { dashboardId } : {}),
      ...(mode ? { mode } : {}),
      datasourceId,
    }),
    onChange: onDraftChange,
  });
  const { send, ready } = chat;

  // After the plan's messages load: a message sent first would drop them from the rail.
  useEffect(() => {
    if (!handoff || handoffSent.current || !ready) return;
    handoffSent.current = true;
    send(handoff.text, handoff.mentions);
  }, [handoff, send, ready]);

  return {
    ...chat,
    datasourceName,
    // Spread onto DashboardBuilderRail, which also needs onClose.
    rail: {
      ...chat.rail,
      datasourceName,
      mentionItems,
      mentionItemsReady,
    },
  };
}
