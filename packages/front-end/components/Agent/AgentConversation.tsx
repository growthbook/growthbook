import React from "react";
import clsx from "clsx";
import { Flex, Grid } from "@radix-ui/themes";
import type { IconType } from "react-icons";
import type { AIChatMessage } from "shared/ai-chat";
import Markdown from "@/components/Markdown/Markdown";
import Button from "@/ui/Button";
import Text from "@/ui/Text";
import { AIFeedbackEventName } from "@/types/app-events";
import type { ActiveTurnItem } from "@/enterprise/hooks/useAIChat/types";
import {
  AssistantBubble,
  UserBubble,
  ErrorBubble,
  ToolStatusIcon,
  InlineLinkLoadingIndicator,
} from "@/enterprise/components/AIChat/AIChatPrimitives";
import CollapsedSteps, {
  type CollapsedStepItem,
} from "@/enterprise/components/AIChat/CollapsedSteps";
import ToolUsageDetails from "@/enterprise/components/AIChat/ToolUsageDetails";
import {
  AIChatFeedback,
  type FeedbackState,
} from "@/enterprise/components/AIChat/AIChatFeedback";
import MessageTokens from "@/enterprise/components/AIChat/MessageTokens";
import { isWaitingForMarkdownLink } from "@/enterprise/hooks/useAIChat/useTypewriter";
import { findToolCallPart } from "@/enterprise/hooks/useAIChat/pairAIChatToolMessages";
import { extractExplorationResultData } from "@/enterprise/hooks/useAIChat/extractExplorationResultData";
import RetentionNote from "@/enterprise/components/AIChat/RetentionNote";
import ExplorationBubble, {
  type RunAgainRequest,
  chartDataFromRecord,
} from "@/enterprise/components/ProductAnalytics/AIChat/ExplorationBubble";
import aiChatStyles from "@/enterprise/components/AIChat/AIChatPrimitives.module.scss";
import ChatComposer from "@/enterprise/components/AIChat/Composer/ChatComposer";
import {
  type MessageTurn,
  groupMessagesByTurn,
  classifyTurn,
  assistantText,
  getUserText,
} from "./agentMessageUtils";
import AskUserCard from "./AskUserCard";
import ConfirmActionCard from "./ConfirmActionCard";
import { resolveAgentInternalHref } from "./agentLinkUtils";
import { LIMIT_CALLOUT_ID } from "./AiAssistantLimitCallout";
import { formatResetsIn } from "./aiAssistantLimit";
import {
  CALL_API_LABEL,
  TOOL_STATUS_LABELS,
  type AgentConversationState,
} from "./useAgentConversation";

/** Each is off unless set. */
export interface AgentConversationLook {
  /** Soft user bubbles, in the larger text size. */
  soft?: boolean;
  /** On the Markdown of answers. */
  proseClassName?: string;
  tableFrameClassName?: string;
  truncateChartTitles?: boolean;
}

export interface StarterPrompt {
  prompt: string;
  Icon: IconType;
}

function resolveAgentPanelInternalHref(href: string): string | null {
  const currentOrigin =
    typeof window === "undefined" ? null : window.location.origin;
  return resolveAgentInternalHref(href, currentOrigin);
}

// ---------------------------------------------------------------------------
// Persisted turn rendering helpers
// ---------------------------------------------------------------------------

function persistedToolLabel(toolName: string): string {
  return TOOL_STATUS_LABELS[toolName] ?? toolName;
}

/**
 * Build collapsed-step items for a persisted turn. Assistant text becomes a
 * text step; each tool-result is paired back to its originating tool-call (for
 * the input args) and rendered with an expandable `ToolUsageDetails` block so
 * the user can inspect exactly what was sent and returned.
 *
 * `allMessages` is the turn's full message list (used to resolve tool-call args
 * by id); `openStateRef` preserves each detail block's open/closed state across
 * the active → persisted remount.
 */
function preWorkToSteps(
  preWork: AIChatMessage[],
  allMessages: AIChatMessage[],
  openStateRef: React.MutableRefObject<Record<string, boolean>>,
): CollapsedStepItem[] {
  return preWork.flatMap((msg): CollapsedStepItem[] => {
    if (msg.role === "assistant") {
      const text = assistantText(msg);
      // The final reply already says it was removed
      if (!text.trim() || msg.contentExpired) return [];
      return [{ key: msg.id, kind: "text", label: text }];
    }
    if (msg.role === "tool") {
      return msg.content.flatMap((part, i): CollapsedStepItem[] => {
        const pairedCall = findToolCallPart(allMessages, part);
        const resultData = extractExplorationResultData(
          part.toolName,
          pairedCall?.args,
          part.result,
        );
        if (resultData && chartDataFromRecord(resultData)) return [];
        return [
          {
            key: `${msg.id}-r${i}`,
            kind: "tool" as const,
            label: persistedToolLabel(part.toolName),
            status: (part.isError ? "error" : "done") as "done" | "error",
            details: (
              <ToolUsageDetails
                toolInput={pairedCall?.args}
                toolOutput={part.result}
                toolCallId={part.toolCallId}
                openStateRef={openStateRef}
              />
            ),
          },
        ];
      });
    }
    return [];
  });
}

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

/**
 * The conversation, to go inside the panel's scrolling column: persisted
 * turns, the active turn with its live steps, and the card for a question or
 * a parked mutation. `intro` shows while it's empty.
 */
export default function AgentConversation({
  conversation,
  intro,
  look = {},
  portalZIndex,
}: {
  conversation: AgentConversationState;
  intro?: React.ReactNode;
  look?: AgentConversationLook;
  /** Above the panel, for what its feedback opens. */
  portalZIndex: number;
}) {
  const {
    messages,
    activeTurnItems,
    displayedTextMap,
    loading,
    isLoadingConversation,
    waitingForNextStep,
    error,
    askPrompt,
    confirmPrompt,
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
    handleAskOption,
    handleConfirmAction,
    handleSend,
    limitReached,
  } = conversation;
  // Hidden while it couldn't send: during a reply, or at the daily limit
  const runAgain =
    loading || limitReached
      ? undefined
      : ({ message, snapshotId }: RunAgainRequest) =>
          handleSend({ text: message, mentions: [], skills: [] }, snapshotId);

  const latestActivityItem = [...visibleItems]
    .reverse()
    .find(
      (item) =>
        item.kind === "thinking" ||
        (item.kind === "tool-status" &&
          !(
            item.status === "done" &&
            item.toolResultData &&
            chartDataFromRecord(item.toolResultData)
          )),
    );
  const foldLatestActivity =
    waitingForNextStep && latestActivityItem?.kind === "tool-status";
  const activityItems = foldLatestActivity
    ? [...collapsedItems, latestActivityItem]
    : collapsedItems;
  const collapsedActiveSteps = activeItemsToSteps(
    activityItems,
    displayedTextMap,
    toolDetailsOpenRef,
  );
  const activeStatus = waitingForNextStep
    ? {
        key: "reviewing-results",
        label: "Reviewing results…",
        status: "running" as const,
      }
    : latestActivityItem?.kind === "tool-status"
      ? {
          key: latestActivityItem.toolCallId,
          label: latestActivityItem.label || CALL_API_LABEL,
          status: latestActivityItem.status,
        }
      : latestActivityItem?.kind === "thinking"
        ? {
            key: latestActivityItem.id,
            label: "Thinking…",
            status: "running" as const,
          }
        : loading && activeTurnItems.length === 0
          ? {
              key: "thinking",
              label: "Thinking…",
              status: "running" as const,
            }
          : null;
  const persistedTurns = groupMessagesByTurn(messages);
  // A confirm/cancel decision resumes the last turn without a user bubble, so
  // its live steps belong in that turn's drawer rather than a second one.
  const continuesLastTurn =
    (loading || activeTurnItems.length > 0) &&
    messages.length > 0 &&
    messages[messages.length - 1].role !== "user";
  const confirmationPending =
    confirmPrompt !== null && (!confirmPrompt.resolved || loading);
  const interactionPending =
    (askPrompt !== null && !askPrompt.resolved) || confirmationPending;

  return (
    <>
      {messages.length === 0 && !loading && !isLoadingConversation && !error
        ? intro
        : null}

      {persistedTurns.map((turn, idx) => (
        <PersistedTurn
          key={idx}
          turn={turn}
          onRunAgain={runAgain}
          toolDetailsOpenRef={toolDetailsOpenRef}
          feedbackMap={feedbackMap}
          onFeedbackSubmit={handleFeedbackSubmit}
          feedbackTrackingEventName="AI Assistant Feedback"
          stepsExpanded={
            idx === persistedTurns.length - 1 && stepsExpandedRef.current
          }
          onStepsToggle={
            idx === persistedTurns.length - 1 ? handleStepsToggle : undefined
          }
          awaitingInteraction={
            interactionPending && idx === persistedTurns.length - 1
          }
          liveSteps={
            continuesLastTurn && idx === persistedTurns.length - 1
              ? collapsedActiveSteps
              : undefined
          }
          look={look}
          portalZIndex={portalZIndex}
        />
      ))}

      {(loading ||
        (!continuesLastTurn && collapsedActiveSteps.length > 0) ||
        visibleItems.length > 0 ||
        activeStatus) && (
        <Flex
          ref={activeTurnRef}
          direction="column"
          gap="3"
          style={{ minHeight: activeTurnMinHeight }}
        >
          {!continuesLastTurn && collapsedActiveSteps.length > 0 && (
            <CollapsedSteps
              count={collapsedActiveSteps.length}
              items={collapsedActiveSteps}
              defaultExpanded={stepsExpandedRef.current}
              onToggle={handleStepsToggle}
            />
          )}

          {visibleItems.map((item) => {
            if (item === latestActivityItem) return null;
            const rendered = (
              <ActiveTurnItemRow
                item={item}
                displayedTextMap={displayedTextMap}
                toolDetailsOpenRef={toolDetailsOpenRef}
                look={look}
              />
            );
            const key = item.kind === "tool-status" ? item.toolCallId : item.id;
            return (
              <div
                key={key}
                className={`${aiChatStyles.activeTurnItemWrapper}${
                  item.kind === "text" &&
                  fadingTextIds.has(item.id) &&
                  item.id !== contextTextId
                    ? ` ${aiChatStyles.collapsingItem}`
                    : ""
                }`}
              >
                {rendered}
              </div>
            );
          })}

          {activeStatus && (
            <CollapsedSteps count={0} items={[]} active={activeStatus} />
          )}
        </Flex>
      )}

      {error && <ErrorBubble>{error}</ErrorBubble>}

      {askPrompt && !askPrompt.resolved && (
        <AskUserCard
          prompt={askPrompt}
          loading={loading}
          onSelect={handleAskOption}
        />
      )}

      {confirmPrompt && !confirmPrompt.resolved && (
        <ConfirmActionCard
          prompt={confirmPrompt}
          loading={loading}
          onDecide={handleConfirmAction}
        />
      )}
    </>
  );
}

/** The message box; disabled at the daily limit. */
export function AgentComposer({
  conversation,
  quickSuggestions,
  seamless,
}: {
  conversation: AgentConversationState;
  /** Complete a draft that starts one of these, until a message is sent. */
  quickSuggestions: string[];
  seamless?: boolean;
}) {
  const {
    messages,
    conversationId,
    loading,
    isLocalStream,
    input,
    setInput,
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
  } = conversation;
  return (
    <ChatComposer
      variant="compact"
      seamless={seamless}
      ref={composerRef}
      autoFocus
      mentionItems={mentionItems}
      mentionItemsReady={mentionItemsReady}
      skillItems={skillItems}
      autocomplete={aiAutocompleteEnabled && !limitReached}
      suggestedReply={limitReached ? undefined : suggestedReply}
      quickSuggestions={
        messages.length === 0 && !limitReached ? quickSuggestions : undefined
      }
      disabled={limitReached}
      describedBy={limitReached ? LIMIT_CALLOUT_ID : undefined}
      conversationId={conversationId}
      value={input}
      onChange={setInput}
      onSend={handleSend}
      onCancel={cancelGeneration}
      loading={loading}
      isLocalStream={isLocalStream}
      placeholder={
        limitReached
          ? `Available again ${resetsAt ? formatResetsIn(resetsAt, Date.now()) : "after the daily reset"}`
          : "Ask GrowthBook anything…"
      }
    />
  );
}

export function StarterPromptGrid({
  prompts,
  columns,
  onPick,
}: {
  prompts: StarterPrompt[];
  columns: "1" | "2";
  onPick: (prompt: string) => void;
}) {
  return (
    <Grid columns={columns} gap="2">
      {prompts.map(({ prompt, Icon }) => (
        <Button
          key={prompt}
          variant="outline"
          color="gray"
          size="sm"
          icon={
            <Flex
              align="center"
              justify="center"
              style={{
                width: 26,
                height: 26,
                flexShrink: 0,
                borderRadius: "var(--radius-2)",
                background: "var(--violet-a4)",
                color: "var(--violet-11)",
              }}
            >
              <Icon size={16} />
            </Flex>
          }
          onClick={() => onPick(prompt)}
          className={aiChatStyles.suggestedPrompt}
        >
          {prompt}
        </Button>
      ))}
    </Grid>
  );
}

function activeItemsToSteps(
  items: ActiveTurnItem[],
  displayedTextMap: Map<string, string>,
  openStateRef: React.MutableRefObject<Record<string, boolean>>,
): CollapsedStepItem[] {
  return items.flatMap((item): CollapsedStepItem[] => {
    if (item.kind === "text") {
      const content = displayedTextMap.get(item.id) ?? item.content;
      if (!content) return [];
      return [{ key: item.id, kind: "text", label: content }];
    }
    if (item.kind === "tool-status") {
      return [
        {
          key: item.toolCallId,
          kind: "tool",
          label: item.label,
          status: item.status,
          details: (
            <ToolUsageDetails
              toolInput={item.toolInput}
              argsTextPreview={item.argsTextPreview}
              toolOutput={item.toolOutput}
              toolCallId={item.toolCallId}
              openStateRef={openStateRef}
            />
          ),
        },
      ];
    }
    return [];
  });
}

/**
 * A single active-turn item rendered inline: tool-status pill, streamed text
 * bubble, or thinking placeholder.
 */
function ActiveTurnItemRow({
  item,
  displayedTextMap,
  toolDetailsOpenRef,
  look,
}: {
  item: ActiveTurnItem;
  displayedTextMap: Map<string, string>;
  toolDetailsOpenRef: React.MutableRefObject<Record<string, boolean>>;
  look: AgentConversationLook;
}) {
  if (item.kind === "tool-status") {
    const chartData = item.toolResultData
      ? chartDataFromRecord(item.toolResultData)
      : null;
    if (chartData && item.status === "done") {
      return (
        <ExplorationBubble
          chartData={chartData}
          compact
          showSaveAction={false}
          truncateTitle={look.truncateChartTitles}
          toolTransparency={
            <ToolUsageDetails
              embedded
              summaryLabel="Query & tool response"
              toolInput={item.toolInput}
              argsTextPreview={item.argsTextPreview}
              toolOutput={item.toolOutput}
              toolCallId={item.toolCallId}
              openStateRef={toolDetailsOpenRef}
            />
          }
        />
      );
    }
    return (
      <Flex align="center" gap="2">
        <ToolStatusIcon status={item.status} />
        <Text size="sm" color="text-low">
          {item.label || CALL_API_LABEL}
        </Text>
      </Flex>
    );
  }
  if (item.kind === "text") {
    const displayed = displayedTextMap.get(item.id) ?? item.content;
    const waitingForLink = isWaitingForMarkdownLink(
      item.content,
      displayed.length,
    );
    if (!displayed && !waitingForLink) return null;
    return (
      <AssistantBubble>
        <Markdown
          resolveInternalHref={resolveAgentPanelInternalHref}
          className={clsx(
            look.proseClassName,
            waitingForLink && aiChatStyles.streamingMarkdown,
          )}
          tableFrameClassName={look.tableFrameClassName}
        >
          {displayed}
        </Markdown>
        {waitingForLink && <InlineLinkLoadingIndicator />}
      </AssistantBubble>
    );
  }
  if (item.kind === "thinking") {
    return null;
  }
  return null;
}

/**
 * Renders a single persisted turn: user bubble (if any), the collapsed
 * "Completed N steps" drawer for intermediate work, then the assistant's
 * visible reply (the last plain-text message). `liveSteps` are the active
 * turn's collapsed steps when it is resuming this turn; they join its drawer.
 */
function PersistedTurn({
  turn,
  toolDetailsOpenRef,
  feedbackMap,
  onFeedbackSubmit,
  feedbackTrackingEventName,
  stepsExpanded,
  onStepsToggle,
  awaitingInteraction,
  liveSteps,
  look,
  portalZIndex,
  onRunAgain,
}: {
  turn: MessageTurn;
  toolDetailsOpenRef: React.MutableRefObject<Record<string, boolean>>;
  feedbackMap: Record<string, FeedbackState>;
  onFeedbackSubmit: (
    messageId: string,
    rating: "positive" | "negative" | null,
    comment: string,
  ) => void;
  feedbackTrackingEventName?: AIFeedbackEventName;
  stepsExpanded: boolean;
  onStepsToggle?: (expanded: boolean) => void;
  awaitingInteraction: boolean;
  liveSteps?: CollapsedStepItem[];
  look: AgentConversationLook;
  portalZIndex: number;
  onRunAgain?: (request: RunAgainRequest) => void;
}) {
  const {
    preWork,
    replyContent,
    replyMessageId,
    replyIsError,
    replyAwaitsUser,
    replyExpired,
  } = classifyTurn(turn.rest, {
    awaitingInteraction,
    continuing: liveSteps !== undefined,
  });
  const steps = [
    ...preWorkToSteps(preWork, turn.rest, toolDetailsOpenRef),
    ...(liveSteps ?? []),
  ];
  const charts = preWork.flatMap((msg) => {
    if (msg.role !== "tool") return [];
    return msg.content.flatMap((part, i) => {
      const pairedCall = findToolCallPart(turn.rest, part);
      const resultData = extractExplorationResultData(
        part.toolName,
        pairedCall?.args,
        part.result,
      );
      const chartData = resultData ? chartDataFromRecord(resultData) : null;
      if (!chartData) return [];
      return [
        <ExplorationBubble
          key={`${msg.id}-chart-${i}`}
          chartData={chartData}
          animate={false}
          onRunAgain={onRunAgain}
          compact
          showSaveAction={false}
          truncateTitle={look.truncateChartTitles}
          toolTransparency={
            <ToolUsageDetails
              embedded
              summaryLabel="Query & tool response"
              toolInput={pairedCall?.args}
              toolOutput={part.result}
              toolCallId={part.toolCallId}
              openStateRef={toolDetailsOpenRef}
            />
          }
        />,
      ];
    });
  });
  const hasReply = replyContent !== null && replyContent.trim().length > 0;

  return (
    <>
      {turn.user && (
        <UserBubble soft={look.soft}>
          <Text size={look.soft ? "md" : "sm"}>
            <MessageTokens
              text={getUserText(turn.user)}
              mentions={
                turn.user.role === "user" ? turn.user.mentions : undefined
              }
              skills={turn.user.role === "user" ? turn.user.skills : undefined}
            />
          </Text>
        </UserBubble>
      )}

      {steps.length > 0 && (
        <CollapsedSteps
          count={steps.length}
          items={steps}
          defaultExpanded={stepsExpanded}
          onToggle={onStepsToggle}
        />
      )}

      {charts}

      {hasReply && replyIsError && <ErrorBubble>{replyContent}</ErrorBubble>}

      {hasReply && !replyIsError && replyExpired && (
        <RetentionNote what="Reply" />
      )}

      {hasReply && !replyIsError && !replyExpired && (
        <AssistantBubble>
          <Markdown
            resolveInternalHref={resolveAgentPanelInternalHref}
            className={look.proseClassName}
            tableFrameClassName={look.tableFrameClassName}
          >
            {replyContent}
          </Markdown>
        </AssistantBubble>
      )}

      {hasReply &&
        !replyIsError &&
        !replyExpired &&
        !replyAwaitsUser &&
        replyMessageId && (
          <AIChatFeedback
            messageId={replyMessageId}
            value={feedbackMap[replyMessageId] ?? { rating: null, comment: "" }}
            onSubmit={onFeedbackSubmit}
            trackingEventName={feedbackTrackingEventName}
            popoverZIndex={portalZIndex}
          />
        )}
    </>
  );
}
