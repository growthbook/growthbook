import { Box, Flex, IconButton } from "@radix-ui/themes";
import { Fragment, MouseEvent, ReactNode, RefObject } from "react";
import clsx from "clsx";
import { PiChatText, PiCircle, PiPencilSimple, PiX } from "react-icons/pi";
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
import PylonChatVisibility from "@/components/Auth/PylonChatVisibility";
import { useIsomorphicLayoutEffect } from "@/hooks/useIsomorphicLayoutEffect";
import { useAgentPanel } from "@/components/Agent/AgentPanelContext";
import {
  removeRootProperty,
  ROOT_PROPERTY,
  setRootProperty,
} from "@/components/Layout/rootState";
import {
  AssistantAdapter,
  AssistantStep,
  AssistantToolCall,
  toolCallsFromMessages,
} from "./assistantSteps";
import styles from "./AssistantRail.module.scss";

type Turn =
  | { kind: "user"; id: string; text: string }
  | { kind: "ai"; id: string; calls: AssistantToolCall[]; texts: string[] };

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

function StepIcon({ state }: { state: AssistantStep["state"] }) {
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
  name,
  adapter,
  calls,
  texts,
  active = false,
  collapsed = false,
}: {
  name: string;
  adapter: AssistantAdapter;
  calls: AssistantToolCall[];
  texts: string[];
  // The turn still running: it keeps its steps open.
  active?: boolean;
  // A turn with a later message below it: cut short until the user opens it.
  collapsed?: boolean;
}) {
  const steps = adapter.steps(calls);
  // What a finished turn lists: planned steps that never ran are left out.
  const ran = steps.filter((step) => step.state !== "pending");
  const doneCount = ran.filter((step) => step.state === "done").length;
  const changes = adapter.changes(calls);
  // A write that failed or was declined changed nothing.
  const editing = calls.some((c) => c.status !== "error" && adapter.isWrite(c));
  // Only a write can be "not applied"; a read that failed changed nothing to begin with.
  const failed = ran.filter(
    (step) =>
      step.state === "error" &&
      calls.some((c) => c.id === step.key && adapter.isWrite(c)),
  );
  const body = (
    <Flex direction="column" gap="2">
      {doneCount > 0 && !active ? (
        <Box className={styles.stepsDone}>
          <CollapsedSteps
            count={doneCount}
            items={ran
              .filter((step) => step.state === "done")
              .map((step) => ({
                key: step.key,
                kind: "tool",
                label: `${step.label} ${step.detail}`.trim(),
                status: "done",
              }))}
          />
        </Box>
      ) : null}
      {/* Stays in view once the turn ends: a step that failed changed nothing. */}
      {active
        ? null
        : failed.map((step) => (
            <Flex key={step.key} align="start" gap="2">
              <Flex align="center" height="var(--line-height-1)" flexShrink="0">
                <ToolStatusIcon status="error" />
              </Flex>
              <Text size="sm" overflowWrap="anywhere">
                Not applied: {`${step.label} ${step.detail}`.trim()}
              </Text>
            </Flex>
          ))}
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
            Changes to {adapter.subject}
          </Text>
          {changes.map(({ icon: Icon, text }, i) => (
            <Flex key={i} align="center" gap="2">
              <Icon color="var(--slate-10)" />
              <Text size="sm">{text}</Text>
            </Flex>
          ))}
        </Flex>
      ) : null}
    </Flex>
  );
  return (
    <Flex direction="column" gap="2" className={styles.aiMessage}>
      <Flex align="center" gap="2">
        <AIAnalystLabel label={name} mb="0" />
        <Badge
          size="xs"
          variant="soft"
          color={editing ? "violet" : "blue"}
          label={
            <Flex align="center" gap="1">
              {editing ? <PiPencilSimple /> : <PiChatText />}
              {editing ? `Editing ${adapter.subject}` : "Answer"}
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

export type AssistantMessagesProps = {
  // The assistant's own name, apart from the app-wide AI Assistant.
  name: string;
  adapter: AssistantAdapter;
  messages: AIChatMessage[];
  activeTurnItems: ActiveTurnItem[];
  displayedTextMap: Map<string, string>;
  loading: boolean;
  // A call waiting for the user's approval before the agent can continue.
  confirmPrompt: ConfirmActionPrompt | null;
  onDecide: (decision: "confirm" | "cancel") => void;
  error: string | null;
  // Shown before the first message.
  empty: string;
  // Draws a user's message; null falls back to the plain bubble.
  userMessage?: (text: string) => ReactNode;
  // Draws the approval card; null falls back to the standard one.
  confirmCard?: (prompt: ConfirmActionPrompt) => ReactNode;
};

// The conversation itself, for a rail or a full page.
export function AssistantMessages({
  name,
  adapter,
  messages,
  activeTurnItems,
  displayedTextMap,
  loading,
  confirmPrompt,
  onDecide,
  error,
  empty,
  userMessage,
  confirmCard,
}: AssistantMessagesProps) {
  const turns = toTurns(messages);
  const activeCalls: AssistantToolCall[] = activeTurnItems.flatMap((item) =>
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
          <Fragment key={turn.id}>
            {userMessage?.(turn.text) ?? (
              <UserBubble>
                <Text size="md">{turn.text}</Text>
              </UserBubble>
            )}
          </Fragment>
        ) : (
          <AiMessage
            key={turn.id}
            name={name}
            adapter={adapter}
            calls={turn.calls}
            texts={turn.texts}
            collapsed={i < turns.length - 1 || loading}
          />
        ),
      )}
      {hasActive ? (
        <AiMessage
          active
          name={name}
          adapter={adapter}
          calls={activeCalls}
          texts={activeTexts}
        />
      ) : null}
      {/* Shown for the whole turn, so the rail never sits still while the assistant works. */}
      {loading ? (
        <ThinkingBubble
          label={
            activeCalls.some((c) => adapter.isWrite(c))
              ? `Working on the ${adapter.subject}…`
              : "Thinking…"
          }
        />
      ) : null}
      {confirmPrompt && !confirmPrompt.resolved
        ? (confirmCard?.(confirmPrompt) ?? (
            <ConfirmActionCard
              prompt={confirmPrompt}
              loading={loading}
              onDecide={onDecide}
            />
          ))
        : null}
      {error ? (
        <Callout status="error" size="sm">
          {error}
        </Callout>
      ) : null}
    </>
  );
}

// A docked panel's width (AssistantRail.module.scss).
export const DOCKED_PANEL_WIDTH = 380;

// Full-height panels beside the page, as the global AI Assistant: the page leaves `width` for them.
export function useDockedPanels(width: number): boolean {
  const { docked, presence } = useAgentPanel();
  // Set again when the global panel closes: its own cleanup clears the same property.
  useIsomorphicLayoutEffect(() => {
    if (!docked || !width) return;
    setRootProperty(ROOT_PROPERTY.agentRailWidth, `${width}px`);
    return () => removeRootProperty(ROOT_PROPERTY.agentRailWidth);
  }, [docked, width, presence]);
  return docked;
}

export default function AssistantRail({
  placeholder,
  hint,
  input,
  setInput,
  onSend,
  mentionItems,
  mentionItemsReady,
  isLocalStream,
  onCancel,
  onClose,
  onClick,
  embedded = false,
  beside = 0,
  besideLeft = 0,
  scrollContainerRef,
  messagesEndRef,
  onScroll,
  ...messages
}: AssistantMessagesProps & {
  placeholder: string;
  // One line under the composer on what the assistant may change.
  hint: string;
  input: string;
  setInput: (value: string) => void;
  onSend: (text: string, mentions?: AIChatMention[]) => void;
  mentionItems: MentionItem[];
  mentionItemsReady: boolean;
  isLocalStream: boolean;
  onCancel: () => void;
  onClose?: () => void;
  // Any click in the rail, e.g. to follow a link in a reply.
  onClick?: (e: MouseEvent<HTMLElement>) => void;
  // Inside another panel, such as a tab: no header, and it fills that panel.
  embedded?: boolean;
  // Width of a panel docked to its right.
  beside?: number;
  // Width of a panel docked to its left.
  besideLeft?: number;
  scrollContainerRef: RefObject<HTMLDivElement>;
  messagesEndRef: RefObject<HTMLDivElement>;
  onScroll: () => void;
}) {
  const { name, loading } = messages;
  const docked =
    useDockedPanels(embedded ? 0 : DOCKED_PANEL_WIDTH + beside + besideLeft) &&
    !embedded;

  return (
    <div
      className={clsx(
        styles.rail,
        docked && styles.docked,
        embedded && styles.embedded,
      )}
      style={docked && beside ? { right: beside } : undefined}
      onClick={onClick}
    >
      {embedded ? null : (
        <Flex
          align="center"
          gap="2"
          px="3"
          py="3"
          className={styles.railHeader}
        >
          <Box flexGrow="1">
            <AIAnalystLabel label={name} mb="0" />
          </Box>
          <IconButton
            variant="ghost"
            color="violet"
            aria-label={`Close ${name}`}
            title={`Close ${name}`}
            onClick={onClose}
            mr="1"
          >
            <PiX />
          </IconButton>
        </Flex>
      )}

      <div
        className={styles.messages}
        role="log"
        aria-live="polite"
        ref={scrollContainerRef}
        onScroll={onScroll}
      >
        <Flex direction="column" gap="4" p="4">
          <AssistantMessages {...messages} />
          <div ref={messagesEndRef} />
        </Flex>
      </div>

      {/* The live chat bubble would sit on the input, so it hides while this is open, as for the global panel. */}
      <PylonChatVisibility hidden />
      <Flex direction="column" className={styles.railFooter}>
        {/* The composer pads itself by 24px a side; this narrow panel keeps 12px. */}
        <Box mx="-3">
          <ChatComposer
            variant="compact"
            seamless
            value={input}
            onChange={setInput}
            onSend={({ text, mentions }) => onSend(text, mentions)}
            onCancel={onCancel}
            loading={loading}
            isLocalStream={isLocalStream}
            mentionItems={mentionItems}
            mentionItemsReady={mentionItemsReady}
            placeholder={placeholder}
            autoFocus
          />
        </Box>
        {/* Pulled up into the room the composer leaves under itself. */}
        <Flex align="center" justify="between" gap="3" px="3" pb="3" mt="-5">
          <Text color="text-low" size="sm" truncate title={hint}>
            {hint}
          </Text>
          <AIUsageIndicator busy={loading} />
        </Flex>
      </Flex>
    </div>
  );
}
