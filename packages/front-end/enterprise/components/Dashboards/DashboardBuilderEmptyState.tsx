import { Box, Flex } from "@radix-ui/themes";
import { useRouter } from "next/router";
import { useCallback, useState } from "react";
import { flushSync } from "react-dom";
import type { IconType } from "react-icons";
import {
  PiCaretDown,
  PiChartBar,
  PiChatText,
  PiCode,
  PiFunnel,
  PiLayout,
  PiSparkle,
  PiTextAlignLeft,
} from "react-icons/pi";
import { ago } from "shared/dates";
import { DashboardBlockType, DashboardInterface } from "shared/enterprise";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useAuth } from "@/services/auth";
import { useDashboards } from "@/hooks/useDashboards";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import PageHead from "@/components/Layout/PageHead";
import Heading from "@/ui/Heading";
import LinkButton from "@/ui/LinkButton";
import { Popover } from "@/ui/Popover";
import SegmentedControl from "@/ui/SegmentedControl";
import { Select, SelectItem } from "@/ui/Select";
import { dataSourceConnections } from "@/services/eventSchema";
import Text from "@/ui/Text";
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
  useDashboardBuilderChat,
} from "./useDashboardBuilderChat";
import styles from "./DashboardBuilder.module.scss";

const BLANK_DASHBOARD_HREF = "/product-analytics/dashboards/new?blank=1";

// The blank editor, opened on a block of this type.
const blankHref = (blockType?: DashboardBlockType) =>
  `${BLANK_DASHBOARD_HREF}${blockType ? `&block=${blockType}` : ""}`;

const QUICK_BLOCKS: { type: DashboardBlockType; icon: IconType }[] = [
  { type: "metric-exploration", icon: PiChartBar },
  { type: "funnel-exploration", icon: PiFunnel },
  { type: "sql-exploration", icon: PiCode },
  { type: "markdown", icon: PiTextAlignLeft },
];

const BUILD_FROM_PLAN = "Build the dashboard we planned.";

const noop = () => undefined;

// A planning chat this browser can reopen, shown by its first question.
type PlanningChat = { id: string; text: string; at: number };

export default function DashboardBuilderEmptyState() {
  const router = useRouter();
  const { apiCall } = useAuth();
  const { datasources, project } = useDefinitions();
  const { mutateDashboards } = useDashboards(false);
  const [mode, setMode] = useState<"build" | "ask">("build");
  // The input glides to its new place and the rest cross-fades, where the browser can.
  const switchMode = (next: typeof mode) => {
    if (
      !("startViewTransition" in document) ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      setMode(next);
      return;
    }
    document.startViewTransition(() => flushSync(() => setMode(next)));
  };
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [storedDatasourceId, setDatasourceId] = useDefaultDataSource();
  const datasourceId = storedDatasourceId ?? "";
  // Ask mode plans here, read-only; no dashboard exists until a build starts.
  // Each visit starts a fresh chat; earlier ones are reopened from the list.
  useState(() => sessionStorage.removeItem(builderChatKey(null)));
  const {
    newChat,
    conversationId,
    loadConversation,
    rail: { scrollContainerRef, messagesEndRef, onScroll, ...chat },
  } = useDashboardBuilderChat(null, noop, datasourceId);
  const { input, setInput } = chat;
  // ponytail: remembered per browser, newest first; list them from the server if they must follow the user.
  const [plans, setPlans] = useLocalStorage<PlanningChat[]>(
    "dashboard-builder-plans",
    [],
  );
  const forgetPlan = (id: string) =>
    setPlans((all) => all.filter((p) => p.id !== id));
  const [resumeOpen, setResumeOpen] = useState(false);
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
            builderChatKey(res.dashboard.id),
            conversationId,
          );
          setPlans((all) => all.filter((p) => p.id !== conversationId));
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
      planned,
      project,
      router,
      setPlans,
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
    // A global class: a CSS module would rename the transition that global.scss times.
    <div className="dashboard-composer-transition">
      <ChatComposer
        // The editor reads its placeholder once, so each mode gets its own.
        key={mode}
        variant="hero"
        minRows={asking ? 2 : 4}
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
            ? ({ text, mentions }) => {
                chat.onSend(text, mentions);
                // Listed by its first question, and moved to the top.
                setPlans((all) => [
                  {
                    id: conversationId,
                    text:
                      all.find((p) => p.id === conversationId)?.text ?? text,
                    at: Date.now(),
                  },
                  ...all.filter((p) => p.id !== conversationId),
                ]);
              }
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
              <div className={styles.modeToggle}>
                <SegmentedControl
                  aria-label="Mode"
                  size="sm"
                  value={mode}
                  setValue={(next) =>
                    next === "ask" && plans.length
                      ? setResumeOpen(true)
                      : switchMode(next)
                  }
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
                <Popover
                  open={resumeOpen}
                  onOpenChange={setResumeOpen}
                  anchorOnly
                  triggerAsChild
                  side="bottom"
                  align="start"
                  content={
                    <Flex direction="column" gap="3" width="320px">
                      <Flex align="center" justify="between" gap="3">
                        <Text weight="semibold">Earlier Planning Chats</Text>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            newChat();
                            setResumeOpen(false);
                            switchMode("ask");
                          }}
                        >
                          Start new
                        </Button>
                      </Flex>
                      <Flex
                        direction="column"
                        gap="3"
                        className={styles.planList}
                      >
                        {plans.map((plan) => (
                          <Flex
                            key={plan.id}
                            align="center"
                            justify="between"
                            gap="3"
                          >
                            <Flex direction="column" minWidth="0">
                              <Text size="sm">
                                <span className={styles.clamp}>
                                  {plan.text}
                                </span>
                              </Text>
                              <Text size="sm" color="text-low">
                                {ago(new Date(plan.at))}
                              </Text>
                            </Flex>
                            <Box flexShrink="0">
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  void loadConversation(plan.id);
                                  setResumeOpen(false);
                                  switchMode("ask");
                                }}
                              >
                                Reopen
                              </Button>
                            </Box>
                          </Flex>
                        ))}
                      </Flex>
                    </Flex>
                  }
                  // Over the Ask half, so the arrow points at it.
                  trigger={<span className={styles.askAnchor} />}
                />
              </div>
            )}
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
      <Flex
        direction="column"
        style={{
          height: "calc(100vh - var(--page-top-offset))",
          marginTop: "calc(-1 * var(--page-top-padding))",
          marginBottom: "calc(-1 * var(--page-bottom-padding))",
          minHeight: 0,
        }}
      >
        {breadcrumb}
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
                <Text weight="semibold">Ready to Build?</Text>
                <Text color="text-low" size="sm">
                  The {BUILDER_NAME} turns this plan into a draft dashboard.
                </Text>
              </Flex>
              <Flex flexShrink="0" gap="2">
                <Button
                  variant="ghost"
                  color="red"
                  disabled={creating || chat.loading}
                  onClick={() => {
                    apiCall(`/dashboards/chat/${conversationId}`, {
                      method: "DELETE",
                    }).catch((e) => setError(e.message));
                    forgetPlan(conversationId);
                    newChat();
                  }}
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
          <Box
            flexGrow="1"
            height="1px"
            style={{ background: "var(--slate-a5)" }}
          />
          <Text color="text-low" size="sm">
            or add a block yourself
          </Text>
          <Box
            flexGrow="1"
            height="1px"
            style={{ background: "var(--slate-a5)" }}
          />
        </Flex>
        <Flex gap="2" justify="center" wrap="wrap">
          {QUICK_BLOCKS.map(({ type, icon: Icon }) => (
            <Button
              key={type}
              variant="outline"
              color="gray"
              icon={<Icon />}
              disabled={creating}
              onClick={() => router.push(blankHref(type))}
            >
              {BLOCK_TYPE_INFO[type].name}
            </Button>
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
