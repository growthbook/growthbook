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

  const chat = useAssistantChat({
    endpoint: "/dashboards/chat",
    conversationStorageKey: builderChatKey(dashboardId, owner),
    body: () => ({
      ...(dashboardId ? { dashboardId } : {}),
      datasourceId,
      mode,
    }),
    onChange: onDraftChange,
  });
  const { send } = chat;

  useEffect(() => {
    if (!handoff || handoffSent.current) return;
    handoffSent.current = true;
    send(handoff.text, handoff.mentions);
  }, [handoff, send]);

  return {
    ...chat,
    mode,
    datasourceName,
    // Spread onto DashboardBuilderRail, which also needs onClose.
    rail: {
      ...chat.rail,
      datasourceName,
      mode,
      setMode,
      mentionItems,
      mentionItemsReady,
    },
  };
}
