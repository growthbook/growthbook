import { Box, Flex } from "@radix-ui/themes";
import { useRouter } from "next/router";
import { useCallback, useEffect, useRef, useState } from "react";
import { PiCaretDown, PiChatText, PiLayout, PiSparkle } from "react-icons/pi";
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
import SegmentedControl from "@/ui/SegmentedControl";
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
import ChatComposer, {
  type ComposerSubmission,
} from "@/enterprise/components/AIChat/Composer/ChatComposer";
import { useDefaultDataSource } from "@/enterprise/components/ProductAnalytics/ExplorerContext";
import { AddBlockDropdown } from "./DashboardEditor/DashboardBlockTypeMenu";
import { BLOCK_TYPE_INFO } from "./DashboardEditor/dashboardBlockTypes";
import { BUILDER_NAME, DashboardBuilderMessages } from "./DashboardBuilderRail";
import { storeDashboardBuilderHandoff } from "./dashboardBuilderHandoff";
import {
  builderChatKey,
  useBuilderChatOwner,
  useDashboardBuilderChat,
} from "./useDashboardBuilderChat";
import styles from "./DashboardBuilder.module.scss";

const BLANK_DASHBOARD_HREF = "/product-analytics/dashboards/new?blank=1";

// The blank editor, opened on a block of this type.
const blankHref = (blockType?: DashboardBlockType) =>
  `${BLANK_DASHBOARD_HREF}${blockType ? `&block=${blockType}` : ""}`;

const QUICK_BLOCKS: DashboardBlockType[] = [
  "metric-exploration",
  "funnel-exploration",
  "sql-exploration",
  "markdown",
];

const BUILD_FROM_PLAN = "Build the dashboard we planned.";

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
  const [mode, setMode] = useState<"build" | "ask">("build");
  // The input glides to its new place and the rest cross-fades, where the browser can.
  const switchMode = (next: typeof mode) =>
    withViewTransition(() => setMode(next));
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [storedDatasourceId, setDatasourceId] = useDefaultDataSource();
  const datasourceId = storedDatasourceId ?? "";
  // Ask mode plans here, read-only; no dashboard exists until a build starts.
  // Each visit reopens the latest plan in Ask, or starts fresh in Build.
  const owner = useBuilderChatOwner();
  useState(() => sessionStorage.removeItem(builderChatKey(null, owner)));
  const {
    newChat,
    conversationId,
    loadConversation,
    rail: { scrollContainerRef, messagesEndRef, onScroll, ...chat },
  } = useDashboardBuilderChat(null, noop, datasourceId);
  const { input, setInput } = chat;
  const { data: planData, mutate: mutatePlans } = useApi<{
    conversations: ConversationSummary[];
  }>(PLANS_PATH);
  const plans = planData?.conversations ?? [];
  // A finished reply may have created the chat or named it.
  useEffect(() => {
    if (!chat.loading) void mutatePlans();
  }, [chat.loading, mutatePlans]);
  // Once, when the list first arrives; later refetches leave the view alone.
  const reopened = useRef(false);
  useEffect(() => {
    const latest = planData?.conversations[0];
    if (!planData || reopened.current) return;
    reopened.current = true;
    if (latest) {
      void loadConversation(latest.conversationId).then(() => setMode("ask"));
    }
  }, [planData, loadConversation]);
  const [discarding, setDiscarding] = useState(false);
  const planned = chat.messages.length > 0;

  const startBuild = useCallback(
    async ({
      text,
      mentions,
      mode: as = mode,
    }: Pick<ComposerSubmission, "text" | "mentions"> & {
      mode?: typeof mode;
    }) => {
      const trimmed = text.trim();
      if (!trimmed) {
        setError("Describe what you want to track.");
        return;
      }
      setError(null);
      setCreating(true);
      try {
        const res = await apiCall<{ dashboard: DashboardInterface }>(
          "/dashboards",
          {
            method: "POST",
            body: JSON.stringify({
              title: "Untitled Dashboard",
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
        // The plan goes with it: the new dashboard's chat continues this conversation.
        if (planned) {
          sessionStorage.setItem(
            builderChatKey(res.dashboard.id, owner),
            conversationId,
          );
        }
        storeDashboardBuilderHandoff(res.dashboard.id, {
          text: trimmed,
          mentions,
          datasourceId,
          mode: as,
        });
        mutateDashboards();
        await router.push(`/product-analytics/dashboards/${res.dashboard.id}`);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setCreating(false);
      }
    },
    [
      apiCall,
      conversationId,
      datasourceId,
      mode,
      mutateDashboards,
      owner,
      planned,
      project,
      router,
    ],
  );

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

  const asking = mode === "ask";
  const breadcrumb = (
    <PageHead
      breadcrumb={[
        { display: "Product Analytics", href: "/product-analytics/explore" },
        { display: "Dashboards", href: "/product-analytics/dashboards" },
        { display: "New Dashboard" },
      ]}
    />
  );
  const composer = (
    // Named only while it moves; global.scss times the move.
    <div {...viewTransitionProps("dashboard-composer")}>
      <ChatComposer
        // The editor reads its placeholder once, so each mode gets its own.
        key={mode}
        variant="hero"
        minRows={asking && planned ? 2 : 4}
        dense
        autoFocus
        placeholder={
          asking
            ? "Ask about your data, or talk through what the dashboard should show…"
            : "e.g. Weekly product health: signups, activation, retention and the pages people land on"
        }
        value={input}
        onChange={setInput}
        onSend={
          asking
            ? ({ text, mentions }) => chat.onSend(text, mentions)
            : startBuild
        }
        onCancel={chat.onCancel}
        loading={creating || chat.loading}
        isLocalStream={chat.isLocalStream}
        disabled={creating}
        mentionItems={chat.mentionItems}
        mentionItemsReady={chat.mentionItemsReady}
        sendLabel={asking ? "Ask" : "Generate dashboard"}
        heroToolbar={
          <>
            {/* Once planning has started, Build dashboard is the way on. */}
            {asking && planned ? null : (
              <SegmentedControl
                aria-label="Mode"
                size="sm"
                value={mode}
                setValue={(next) => {
                  if (next === "ask" && !planned && plans[0]) {
                    void loadConversation(plans[0].conversationId);
                  }
                  switchMode(next);
                }}
                options={[
                  {
                    value: "build",
                    label: (
                      <Flex align="center" gap="1">
                        <PiLayout />
                        Build
                      </Flex>
                    ),
                  },
                  {
                    value: "ask",
                    label: (
                      <Flex align="center" gap="1">
                        <PiChatText />
                        Ask
                      </Flex>
                    ),
                  },
                ]}
              />
            )}
            {asking ? (
              <AgentChatHistory
                activeConversationId={conversationId}
                historyPath={PLANS_PATH}
                onSelect={(id) => void loadConversation(id)}
                onNewChat={newChat}
                trigger={(title) => (
                  <Button
                    variant="outline"
                    color="gray"
                    size="sm"
                    icon={<PiCaretDown />}
                    iconPosition="right"
                    aria-label={`${title}. Chats: start a new one or open an earlier one`}
                  >
                    <span className={styles.chatTitle}>{title}</span>
                  </Button>
                )}
              />
            ) : null}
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
  if (asking) {
    return (
      <Flex direction="column" className={styles.shell}>
        {breadcrumb}
        {discarding ? (
          <ConfirmDialog
            title="Discard Chat"
            content={`This deletes the planning chat “${
              plans.find((p) => p.conversationId === conversationId)?.title ??
              "New Chat"
            }”. You can't reopen it.`}
            yesText="Discard chat"
            color="red"
            onConfirm={async () => {
              await apiCall(`/dashboards/chat/${conversationId}`, {
                method: "DELETE",
              });
              void mutatePlans();
              newChat();
              setDiscarding(false);
            }}
            onCancel={() => setDiscarding(false)}
          />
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
          {planned ? (
            <Flex
              align="center"
              justify="between"
              gap="3"
              px="4"
              py="3"
              className={styles.card}
            >
              <Flex direction="column">
                <Text weight="semibold">Ready to build?</Text>
                <Text color="text-low" size="sm">
                  The {BUILDER_NAME} turns this plan into a draft dashboard.
                </Text>
              </Flex>
              <Flex flexShrink="0" gap="2">
                <Button
                  variant="ghost"
                  color="red"
                  disabled={creating || chat.loading}
                  onClick={() => setDiscarding(true)}
                >
                  Discard chat
                </Button>
                <Button
                  icon={<PiSparkle />}
                  loading={creating}
                  disabled={chat.loading}
                  onClick={() =>
                    startBuild({
                      text: BUILD_FROM_PLAN,
                      mentions: [],
                      mode: "build",
                    })
                  }
                >
                  Build dashboard
                </Button>
              </Flex>
            </Flex>
          ) : null}
          {composer}
        </Flex>
      </Flex>
    );
  }

  return (
    <Box className="container-fluid pagecontents">
      {breadcrumb}
      <Flex
        direction="column"
        gap="5"
        mt="8"
        mx="auto"
        width="100%"
        maxWidth="760px"
      >
        <Flex direction="column" gap="1">
          <Heading as="h1" size="xl" weight="semibold">
            Describe a Dashboard
          </Heading>
          <Text color="text-low">
            The {BUILDER_NAME} builds it while you watch. It stays a draft until
            you publish it.
          </Text>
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
            <LinkButton
              key={type}
              href={blankHref(type)}
              variant="outline"
              color="gray"
              icon={BLOCK_TYPE_INFO[type].icon}
              disabled={creating}
            >
              {BLOCK_TYPE_INFO[type].name}
            </LinkButton>
          ))}
          <AddBlockDropdown
            isGeneralDashboard
            addBlockType={(type) => router.push(blankHref(type))}
            trigger={
              <Button
                variant="outline"
                icon={<PiCaretDown />}
                iconPosition="right"
                disabled={creating}
              >
                All blocks
              </Button>
            }
          />
        </Flex>
      </Flex>
    </Box>
  );
}
