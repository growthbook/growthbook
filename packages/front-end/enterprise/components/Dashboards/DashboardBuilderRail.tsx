import { Box, Flex, IconButton } from "@radix-ui/themes";
import { RefObject } from "react";
import clsx from "clsx";
import {
  PiChartBar,
  PiChatText,
  PiCircle,
  PiPencilSimple,
  PiFunnel,
  PiMinusSquare,
  PiPlusSquare,
  PiX,
} from "react-icons/pi";
import type { IconType } from "react-icons";
import type { AIChatMention, AIChatMessage } from "shared/ai-chat";
import { getMessageText } from "shared/ai-chat";
import CollapsedSteps from "@/enterprise/components/AIChat/CollapsedSteps";
import Markdown from "@/components/Markdown/Markdown";
import ConfirmActionCard, {
  type ConfirmActionPrompt,
} from "@/components/Agent/ConfirmActionCard";
import Badge from "@/ui/Badge";
import ExpandableBlock from "@/ui/ExpandableBlock";
import Callout from "@/ui/Callout";
import SegmentedControl from "@/ui/SegmentedControl";
import Text from "@/ui/Text";
import { AIUsageIndicator } from "@/enterprise/components/AIChat/AIUsageWidget";
import {
  AIAnalystLabel,
  ThinkingBubble,
  ToolStatusIcon,
  UserBubble,
} from "@/enterprise/components/AIChat/AIChatPrimitives";
import ChatComposer from "@/enterprise/components/AIChat/Composer/ChatComposer";
import type { MentionItem } from "@/enterprise/components/AIChat/Composer/extensions/metricMention";
import type { ActiveTurnItem } from "@/enterprise/hooks/useAIChat";
import useBottomBarClearance from "@/hooks/useBottomBarClearance";
import { useIsomorphicLayoutEffect } from "@/hooks/useIsomorphicLayoutEffect";
import { useAgentPanel } from "@/components/Agent/AgentPanelContext";
import {
  removeRootProperty,
  ROOT_PROPERTY,
  setRootProperty,
} from "@/components/Layout/rootState";
import {
  BuilderChange,
  builderChanges,
  builderSteps,
  BuilderStep,
  BuilderToolCall,
  isBuilderWrite,
  toolCallsFromMessages,
} from "./dashboardBuilderSteps";
import styles from "./DashboardBuilder.module.scss";

export type BuilderMode = "build" | "ask";

// Its own name, apart from the app-wide AI Assistant.
export const BUILDER_NAME = "AI Dashboard Builder";

type Turn =
  | { kind: "user"; id: string; text: string }
  | { kind: "ai"; id: string; calls: BuilderToolCall[]; texts: string[] };

function toTurns(messages: AIChatMessage[]): Turn[] {
  const turns: Turn[] = [];
  let block: AIChatMessage[] = [];
  const flush = () => {
    if (!block.length) return;
    turns.push({
      kind: "ai",
      id: block[0].id,
      calls: toolCallsFromMessages(block),
      texts: block.flatMap((m) =>
        m.role === "assistant" && getMessageText(m).trim()
          ? [getMessageText(m)]
          : [],
      ),
    });
    block = [];
  };
  for (const msg of messages) {
    if (msg.role === "system") continue;
    if (msg.role === "user") {
      flush();
      turns.push({ kind: "user", id: msg.id, text: getMessageText(msg) });
    } else {
      block.push(msg);
    }
  }
  flush();
  return turns;
}

const CHANGE_ICONS: Record<BuilderChange["kind"], IconType> = {
  added: PiPlusSquare,
  updated: PiPencilSimple,
  renamed: PiPencilSimple,
  removed: PiMinusSquare,
  filtered: PiFunnel,
};

function StepIcon({ state }: { state: BuilderStep["state"] }) {
  // The shared icon has no "not started yet" state.
  return state === "pending" ? (
    <PiCircle size={12} color="var(--slate-8)" />
  ) : (
    <ToolStatusIcon status={state} />
  );
}

// Height an earlier turn is cut to, about five lines.
const CLAMP_PX = 100;

function AiMessage({
  calls,
  texts,
  active = false,
  accent = false,
  collapsed = false,
}: {
  calls: BuilderToolCall[];
  texts: string[];
  // The turn still running: it keeps its steps open and its accent border.
  active?: boolean;
  // The latest reply keeps the accent border once it is done.
  accent?: boolean;
  // A turn with a later message below it: cut short until the user opens it.
  collapsed?: boolean;
}) {
  const steps = builderSteps(calls);
  // What a finished turn lists: planned steps that never ran are left out.
  const ran = steps.filter((step) => step.state !== "pending");
  const doneCount = ran.filter((step) => step.state === "done").length;
  const changes = builderChanges(calls);
  const editing = calls.some(isBuilderWrite);
  const body = (
    <Flex direction="column" gap="2">
      {doneCount > 0 && !active ? (
        <Box className={styles.stepsDone}>
          <CollapsedSteps
            count={doneCount}
            items={ran.map((step) => ({
              key: step.key,
              kind: "tool",
              label: `${step.label} ${step.detail}`.trim(),
              status: step.state === "done" ? "done" : "error",
            }))}
          />
        </Box>
      ) : null}
      {steps.length > 0 && active ? (
        <Flex direction="column" gap="1" p="2" className={styles.card}>
          {steps.map((step) => (
            <Flex key={step.key} align="start" gap="2">
              <Flex align="center" height="var(--line-height-1)" flexShrink="0">
                <StepIcon state={step.state} />
              </Flex>
              <Text
                size="sm"
                overflowWrap="anywhere"
                color={step.state === "pending" ? "text-low" : undefined}
              >
                <Text size="sm" mono>
                  {step.label}
                </Text>{" "}
                <Text size="sm" color="text-low" overflowWrap="anywhere">
                  {step.detail}
                </Text>
              </Text>
            </Flex>
          ))}
        </Flex>
      ) : null}
      {texts.map((text, i) => (
        <Markdown key={i}>{text}</Markdown>
      ))}
      {changes.length > 0 ? (
        <Flex direction="column" gap="1" p="2" className={styles.card}>
          <Text size="sm" weight="semibold" color="text-low">
            Changes to dashboard
          </Text>
          {changes.map((change, i) => {
            const Icon = CHANGE_ICONS[change.kind];
            return (
              <Flex key={i} align="center" gap="2">
                <Icon color="var(--slate-10)" />
                <Text size="sm">{change.text}</Text>
              </Flex>
            );
          })}
        </Flex>
      ) : null}
    </Flex>
  );
  return (
    <Flex
      direction="column"
      gap="2"
      className={clsx(
        (active || accent) && styles.aiMessage,
        (active || accent) && !editing && styles.answer,
      )}
    >
      <Flex align="center" gap="2">
        <AIAnalystLabel label={BUILDER_NAME} mb="0" />
        <Badge
          size="xs"
          variant="soft"
          color={editing ? "violet" : "blue"}
          label={
            <Flex align="center" gap="1">
              {editing ? <PiPencilSimple /> : <PiChatText />}
              {editing ? "Editing dashboard" : "Answer"}
            </Flex>
          }
        />
      </Flex>
      {collapsed ? (
        <ExpandableBlock maxHeight={CLAMP_PX}>{body}</ExpandableBlock>
      ) : (
        body
      )}
    </Flex>
  );
}

// The conversation itself, shared by the rail and the planning page.
export function DashboardBuilderMessages({
  messages,
  activeTurnItems,
  displayedTextMap,
  loading,
  confirmPrompt,
  onDecide,
  error,
  empty,
}: {
  messages: AIChatMessage[];
  activeTurnItems: ActiveTurnItem[];
  displayedTextMap: Map<string, string>;
  loading: boolean;
  confirmPrompt: ConfirmActionPrompt | null;
  onDecide: (decision: "confirm" | "cancel") => void;
  error: string | null;
  // Shown before the first message.
  empty: string;
}) {
  const turns = toTurns(messages);
  const activeCalls: BuilderToolCall[] = activeTurnItems.flatMap((item) =>
    item.kind === "tool-status"
      ? [
          {
            id: item.toolCallId,
            toolName: item.toolName,
            args: item.toolInput,
            status: item.status,
          },
        ]
      : [],
  );
  const activeTexts = activeTurnItems.flatMap((item) =>
    item.kind === "text" ? [displayedTextMap.get(item.id) ?? item.content] : [],
  );
  const hasActive = activeCalls.length > 0 || activeTexts.length > 0;

  return (
    <>
      {turns.length === 0 && !hasActive && !loading ? (
        <Flex direction="column" gap="2" p="3" className={styles.card}>
          <Text size="md" color="text-low">
            {empty}
          </Text>
        </Flex>
      ) : null}
      {turns.map((turn, i) =>
        turn.kind === "user" ? (
          <UserBubble key={turn.id}>
            <Text size="md">{turn.text}</Text>
          </UserBubble>
        ) : (
          <AiMessage
            key={turn.id}
            calls={turn.calls}
            texts={turn.texts}
            accent={i === turns.length - 1 && !loading}
            collapsed={i < turns.length - 1 || loading}
          />
        ),
      )}
      {hasActive ? (
        <AiMessage active calls={activeCalls} texts={activeTexts} />
      ) : null}
      {loading && !hasActive ? <ThinkingBubble label="Thinking…" /> : null}
      {confirmPrompt && !confirmPrompt.resolved ? (
        <ConfirmActionCard
          prompt={confirmPrompt}
          loading={loading}
          onDecide={onDecide}
        />
      ) : null}
      {error ? (
        <Callout status="error" size="sm">
          {error}
        </Callout>
      ) : null}
    </>
  );
}

// A docked panel's width (DashboardBuilder.module.scss).
export const DOCKED_PANEL_WIDTH = 380;

// Full-height panels beside the page, as the global AI Assistant: the page leaves `width` for them.
export function useDockedPanels(width: number): boolean {
  const { docked } = useAgentPanel();
  useIsomorphicLayoutEffect(() => {
    if (!docked || !width) return;
    setRootProperty(ROOT_PROPERTY.agentRailWidth, `${width}px`);
    return () => removeRootProperty(ROOT_PROPERTY.agentRailWidth);
  }, [docked, width]);
  return docked;
}

export default function DashboardBuilderRail({
  dashboardTitle,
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
  onSend,
  mentionItems,
  mentionItemsReady,
  confirmPrompt,
  onDecide,
  onCancel,
  onClose,
  beside = 0,
  scrollContainerRef,
  messagesEndRef,
  onScroll,
}: {
  dashboardTitle: string;
  datasourceName: string;
  messages: AIChatMessage[];
  activeTurnItems: ActiveTurnItem[];
  displayedTextMap: Map<string, string>;
  loading: boolean;
  isLocalStream: boolean;
  error: string | null;
  mode: BuilderMode;
  setMode: (mode: BuilderMode) => void;
  input: string;
  setInput: (value: string) => void;
  onSend: (text: string, mentions?: AIChatMention[]) => void;
  mentionItems: MentionItem[];
  mentionItemsReady: boolean;
  // A call waiting for the user's approval before the agent can continue.
  confirmPrompt: ConfirmActionPrompt | null;
  onDecide: (decision: "confirm" | "cancel") => void;
  onCancel: () => void;
  onClose: () => void;
  // Width of a panel docked to its right.
  beside?: number;
  scrollContainerRef: RefObject<HTMLDivElement>;
  messagesEndRef: RefObject<HTMLDivElement>;
  onScroll: () => void;
}) {
  // Lifts the app's floating help button clear of the input.
  const footerRef = useBottomBarClearance<HTMLDivElement>();
  const modeHint =
    mode === "build"
      ? "Edits stay in the draft until you publish."
      : "Ask never changes the dashboard.";
  const docked = useDockedPanels(DOCKED_PANEL_WIDTH + beside);

  return (
    <div
      className={clsx(styles.rail, docked && styles.docked)}
      style={docked && beside ? { right: beside } : undefined}
    >
      <Flex align="center" gap="2" px="3" py="3" className={styles.railHeader}>
        <Box flexGrow="1">
          <AIAnalystLabel label={BUILDER_NAME} mb="0" />
        </Box>
        <IconButton
          variant="ghost"
          color="violet"
          aria-label={`Close ${BUILDER_NAME}`}
          title={`Close ${BUILDER_NAME}`}
          onClick={onClose}
          mr="1"
        >
          <PiX />
        </IconButton>
      </Flex>

      <div
        className={styles.messages}
        role="log"
        aria-live="polite"
        ref={scrollContainerRef}
        onScroll={onScroll}
      >
        {/* Bottom room so the last message scrolls clear of the lifted help button. */}
        <Flex direction="column" gap="4" p="4" pb="9">
          <DashboardBuilderMessages
            messages={messages}
            activeTurnItems={activeTurnItems}
            displayedTextMap={displayedTextMap}
            loading={loading}
            confirmPrompt={confirmPrompt}
            onDecide={onDecide}
            error={error}
            empty={`I can see your metrics and fact tables${
              datasourceName ? ` in ${datasourceName}` : ""
            }. Ask about this dashboard, or tell me what to change.`}
          />
          <div ref={messagesEndRef} />
        </Flex>
      </div>

      <Flex ref={footerRef} direction="column" className={styles.railFooter}>
        {/* The composer pads itself, so the rows around it carry their own padding. */}
        <Flex align="center" justify="between" gap="2" px="3" py="2">
          <SegmentedControl
            aria-label="Mode"
            size="sm"
            value={mode}
            setValue={setMode}
            options={[
              {
                value: "build",
                label: (
                  <Flex align="center" gap="1">
                    <PiPencilSimple />
                    Edit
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
          <Badge
            size="sm"
            variant="soft"
            color="gray"
            title={dashboardTitle}
            style={{ maxWidth: "50%", overflow: "hidden" }}
            label={
              <Flex align="center" gap="1" minWidth="0">
                <PiChartBar style={{ flexShrink: 0 }} />
                <Text size="sm" truncate>
                  {dashboardTitle}
                </Text>
              </Flex>
            }
          />
        </Flex>
        <ChatComposer
          // The editor reads its placeholder once, so each mode gets its own.
          key={mode}
          variant="compact"
          value={input}
          onChange={setInput}
          onSend={({ text, mentions }) => onSend(text, mentions)}
          onCancel={onCancel}
          loading={loading}
          isLocalStream={isLocalStream}
          mentionItems={mentionItems}
          mentionItemsReady={mentionItemsReady}
          placeholder={
            mode === "build"
              ? "Describe a change to the dashboard…"
              : "Ask about your data…"
          }
        />
        <Flex align="center" justify="between" gap="3" px="3" pb="3">
          <Text color="text-low" size="sm" truncate title={modeHint}>
            {modeHint}
          </Text>
          <AIUsageIndicator busy={loading} />
        </Flex>
      </Flex>
    </div>
  );
}
