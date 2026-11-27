import { Box, Flex } from "@radix-ui/themes";
import { useRouter } from "next/router";
import { useCallback, useEffect, useRef, useState } from "react";
import { PiCaretDown, PiClockCounterClockwise } from "react-icons/pi";
import { DashboardBlockType, DashboardInterface } from "shared/enterprise";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useAuth } from "@/services/auth";
import { useDashboards } from "@/hooks/useDashboards";
import useApi from "@/hooks/useApi";
import type { ConversationSummary } from "@/enterprise/hooks/useAIChat";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import PageHead from "@/components/Layout/PageHead";
import Heading from "@/ui/Heading";
import LinkButton from "@/ui/LinkButton";
import { Select, SelectItem } from "@/ui/Select";
import { dataSourceConnections } from "@/services/eventSchema";
import Text from "@/ui/Text";
import ConfirmDialog from "@/ui/ConfirmDialog";
import AgentChatHistory from "@/components/Agent/AgentChatHistory";
import { useHideAgentPanel } from "@/components/Agent/AgentPanelContext";
import {
  withViewTransition,
  viewTransitionProps,
} from "@/services/viewTransition";
import ChatComposer from "@/enterprise/components/AIChat/Composer/ChatComposer";
import { useDefaultDataSource } from "@/enterprise/components/ProductAnalytics/ExplorerContext";
import { AddBlockDropdown } from "./DashboardEditor/DashboardBlockTypeMenu";
import { BLOCK_TYPE_INFO } from "./DashboardEditor/dashboardBlockTypes";
import { BUILDER_NAME, DashboardBuilderMessages } from "./DashboardBuilderRail";
import { storeDashboardBuilderHandoff } from "./dashboardBuilderHandoff";
import { pendingBuildCall } from "./dashboardBuilderSteps";
import {
  builderChatKey,
  useBuilderChatOwner,
  useDashboardBuilderChat,
} from "./useDashboardBuilderChat";
import styles from "./DashboardBuilder.module.scss";

const BLANK_DASHBOARD_HREF = "/product-analytics/dashboards/new?blank=1";

const QUICK_BLOCKS: DashboardBlockType[] = [
  "metric-exploration",
  "funnel-exploration",
  "sql-exploration",
  "markdown",
];

const BUILD_FROM_PLAN = "Build the dashboard I asked for.";

const noop = () => undefined;

// The user's planning chats, newest first; the dropdown shares this cache.
const PLANS_PATH = "/dashboards/chat";

export default function DashboardBuilderEmptyState() {
  const router = useRouter();
  // This page has its own AI input.
  useHideAgentPanel();
  const { apiCall } = useAuth();
  const { datasources, project } = useDefinitions();
  const { mutateDashboards } = useDashboards(false);
  // The global AI Assistant links here with the user's request filled in.
  const [input, setInput] = useState(
    typeof router.query.prompt === "string" ? router.query.prompt : "",
  );
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [storedDatasourceId, setDatasourceId] = useDefaultDataSource();
  const datasourceId = storedDatasourceId ?? "";
  // Questions and plans run here, read-only; no dashboard exists until the assistant starts a build.
  // Each visit starts a fresh chat; earlier ones open from the chat menu.
  const owner = useBuilderChatOwner();
  const {
    newChat,
    conversationId,
    loadConversation,
    rail: { scrollContainerRef, messagesEndRef, onScroll, ...chat },
  } = useDashboardBuilderChat(null, noop, datasourceId);
  const { data: planData, mutate: mutatePlans } = useApi<{
    conversations: ConversationSummary[];
  }>(PLANS_PATH);
  const plans = planData?.conversations ?? [];
  // A finished reply may have created the chat or named it.
  useEffect(() => {
    if (!chat.loading) void mutatePlans();
  }, [chat.loading, mutatePlans]);
  // The planning chat waiting to be deleted.
  const [discarding, setDiscarding] = useState<string | null>(null);
  const planned = chat.messages.length > 0;
  // The chat sent to on this visit; cleared by Stop.
  const [sentIn, setSentIn] = useState<string | null>(null);
  const buildCall = pendingBuildCall(chat.messages, {
    sentIn,
    conversationId,
    loading: chat.loading,
  });
  const buildTitle =
    typeof buildCall?.args?.title === "string" ? buildCall.args.title : "";

  // A draft dashboard, unpublished until its owner publishes it.
  const createDraft = useCallback(
    async (title: string) => {
      const res = await apiCall<{ dashboard: DashboardInterface }>(
        "/dashboards",
        {
          method: "POST",
          body: JSON.stringify({
            title,
            editLevel: "private",
            shareLevel: "private",
            enableAutoUpdates: false,
            experimentId: "",
            projects: project ? [project] : [],
            blocks: [],
            isDraft: true,
          }),
        },
      );
      mutateDashboards();
      return res.dashboard;
    },
    [apiCall, mutateDashboards, project],
  );

  // Built by hand: the draft opens in its editor, adding a block of this type, with Ask AI beside it.
  const startBlank = async (blockType: DashboardBlockType) => {
    setError(null);
    setCreating(true);
    try {
      const dashboard = await createDraft("Untitled Dashboard");
      await router.push(
        `/product-analytics/dashboards/${dashboard.id}?add=${blockType}`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setCreating(false);
    }
  };

  const startBuild = useCallback(async () => {
    setError(null);
    setCreating(true);
    try {
      const dashboard = await createDraft(buildTitle || "Untitled Dashboard");
      // The plan goes with it: the new dashboard's chat continues this conversation.
      sessionStorage.setItem(
        builderChatKey(dashboard.id, owner),
        conversationId,
      );
      // No longer a plan, so a later visit doesn't list it.
      void mutatePlans(
        (d) =>
          d && {
            conversations: d.conversations.filter(
              (c) => c.conversationId !== conversationId,
            ),
          },
        { revalidate: false },
      );
      storeDashboardBuilderHandoff(dashboard.id, {
        text: BUILD_FROM_PLAN,
        mentions: [],
        datasourceId,
      });
      await router.push(`/product-analytics/dashboards/${dashboard.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setCreating(false);
    }
  }, [
    createDraft,
    conversationId,
    datasourceId,
    mutatePlans,
    buildTitle,
    owner,
    router,
  ]);
  // Once per call: the build leaves this page.
  const built = useRef<string | null>(null);
  const buildId = buildCall?.id ?? null;
  useEffect(() => {
    if (!buildId || built.current === buildId) return;
    built.current = buildId;
    void startBuild();
  }, [buildId, startBuild]);

  if (datasources.length === 0) {
    return (
      <Box className="container-fluid pagecontents">
        <PageHead
          breadcrumb={[
            {
              display: "Product Analytics",
              href: "/product-analytics/explore",
            },
            { display: "Dashboards", href: "/product-analytics/dashboards" },
            { display: "New Dashboard" },
          ]}
        />
        <Flex direction="column" align="center" gap="3" mt="9">
          <Heading as="h1" size="xl" weight="semibold">
            Describe a Dashboard
          </Heading>
          <Text color="text-low" align="center">
            Connect a Data Source so the {BUILDER_NAME} has data to build from.
          </Text>
          <Flex gap="3">
            <LinkButton href="/datasources">Connect a Data Source</LinkButton>
            <LinkButton href={BLANK_DASHBOARD_HREF} variant="ghost">
              Start with a blank dashboard
            </LinkButton>
          </Flex>
        </Flex>
      </Box>
    );
  }

  // The input stays in place until the first message is sent or an earlier chat opened.
  const chatting = planned || chat.loading;
  const breadcrumb = (
    <PageHead
      breadcrumb={[
        { display: "Product Analytics", href: "/product-analytics/explore" },
        { display: "Dashboards", href: "/product-analytics/dashboards" },
        { display: "New Dashboard" },
      ]}
    />
  );
  // Earlier chats, once there are any; opens like the AI Assistant panel's history.
  const history = plans.length ? (
    <AgentChatHistory
      wideGroups
      menuPlacement="end"
      activeConversationId={conversationId}
      historyPath={PLANS_PATH}
      onSelect={(id) => void loadConversation(id)}
      onNewChat={newChat}
      onDelete={setDiscarding}
      trigger={() => (
        <Button
          variant="ghost"
          color="gray"
          size="sm"
          icon={<PiClockCounterClockwise />}
        >
          View history
        </Button>
      )}
    />
  ) : null;
  const composer = (
    // Named only while it moves; global.scss times the move.
    <div {...viewTransitionProps("dashboard-composer")}>
      <ChatComposer
        variant="hero"
        minRows={chatting ? 2 : 4}
        dense
        autoFocus
        placeholder="Describe a dashboard, or ask about your data. e.g. Weekly product health: signups, activation and retention"
        value={input}
        onChange={setInput}
        onSend={({ text, mentions }) => {
          setSentIn(conversationId);
          const send = () => void chat.onSend(text, mentions);
          // The first message moves the input to the bottom.
          if (planned) send();
          else withViewTransition(send);
          setInput("");
        }}
        onCancel={() => {
          setSentIn(null);
          chat.onCancel();
        }}
        loading={creating || chat.loading}
        isLocalStream={chat.isLocalStream}
        disabled={creating}
        mentionItems={chat.mentionItems}
        mentionItemsReady={chat.mentionItemsReady}
        sendLabel="Send"
        heroToolbar={
          <>
            <Flex align="center" gap="2">
              <Text color="text-mid" size="sm">
                Data Source
              </Text>
              <Select
                aria-label="Data Source"
                size="sm"
                value={datasourceId}
                setValue={setDatasourceId}
                disabled={creating || chat.loading}
              >
                {datasources.map((d) => {
                  const connection = dataSourceConnections.find(
                    (c) => c.type === d.type,
                  );
                  return (
                    <SelectItem key={d.id} value={d.id}>
                      <Flex align="center" gap="2">
                        {connection?.icon}
                        {connection ? `${connection.display} · ` : ""}
                        {d.name}
                      </Flex>
                    </SelectItem>
                  );
                })}
              </Select>
            </Flex>
          </>
        }
      />
    </div>
  );

  // Planning: the conversation runs above an input pinned to the bottom; nothing is created yet.
  const deleteDialog = discarding ? (
    <ConfirmDialog
      title="Delete Chat"
      content={`This deletes the planning chat “${
        plans.find((p) => p.conversationId === discarding)?.title ?? "New Chat"
      }”. You can't reopen it.`}
      yesText="Delete chat"
      color="red"
      onConfirm={async () => {
        await apiCall(`/dashboards/chat/${discarding}`, { method: "DELETE" });
        void mutatePlans();
        if (discarding === conversationId) newChat();
        setDiscarding(null);
      }}
      onCancel={() => setDiscarding(null)}
    />
  ) : null;

  if (chatting) {
    return (
      <Flex direction="column" className={styles.shell}>
        {breadcrumb}
        {deleteDialog}
        {history ? (
          <Flex justify="end" mx="auto" width="100%" maxWidth="760px">
            {history}
          </Flex>
        ) : null}
        <div
          className={styles.messages}
          role="log"
          aria-live="polite"
          ref={scrollContainerRef}
          onScroll={onScroll}
        >
          <Flex
            direction="column"
            gap="4"
            py="5"
            mx="auto"
            width="100%"
            maxWidth="760px"
          >
            <DashboardBuilderMessages
              messages={chat.messages}
              activeTurnItems={chat.activeTurnItems}
              displayedTextMap={chat.displayedTextMap}
              loading={chat.loading}
              confirmPrompt={chat.confirmPrompt}
              onDecide={chat.onDecide}
              error={chat.error}
              empty="Ask about your data, or talk through what the dashboard should show. Nothing is created until you build it."
            />
            <div ref={messagesEndRef} />
          </Flex>
        </div>
        <Flex
          direction="column"
          gap="1"
          pb="4"
          mx="auto"
          width="100%"
          maxWidth="760px"
          flexShrink="0"
        >
          {error ? <Callout status="error">{error}</Callout> : null}
          {composer}
        </Flex>
      </Flex>
    );
  }

  return (
    <Box className="container-fluid pagecontents">
      {breadcrumb}
      {deleteDialog}
      <Flex
        direction="column"
        gap="5"
        mt="8"
        mx="auto"
        width="100%"
        maxWidth="760px"
      >
        <Flex justify="between" align="start" gap="3">
          <Flex direction="column" gap="1">
            <Heading as="h1" size="xl" weight="semibold">
              Describe a Dashboard
            </Heading>
            <Text color="text-low">
              Ask about your data, or describe a dashboard and the{" "}
              {BUILDER_NAME} builds it. It stays a draft until you publish it.
            </Text>
          </Flex>
          {history}
        </Flex>

        {error ? <Callout status="error">{error}</Callout> : null}

        {composer}

        <Flex align="center" gap="3">
          <div className={styles.divider} />
          <Text color="text-low" size="sm">
            or add a block yourself
          </Text>
          <div className={styles.divider} />
        </Flex>
        <Flex gap="2" justify="center" wrap="wrap">
          {QUICK_BLOCKS.map((type) => (
            <Button
              key={type}
              onClick={() => startBlank(type)}
              variant="outline"
              color="gray"
              icon={BLOCK_TYPE_INFO[type].icon}
              disabled={creating}
            >
              {BLOCK_TYPE_INFO[type].name}
            </Button>
          ))}
          <AddBlockDropdown
            isGeneralDashboard
            addBlockType={startBlank}
            filterBlockType={(type) => !QUICK_BLOCKS.includes(type)}
            trigger={
              <Button
                variant="outline"
                icon={<PiCaretDown />}
                iconPosition="right"
                disabled={creating}
              >
                More blocks
              </Button>
            }
          />
        </Flex>
      </Flex>
    </Box>
  );
}
