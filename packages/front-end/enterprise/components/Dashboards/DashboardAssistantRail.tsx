import { Flex } from "@radix-ui/themes";
import { useEffect } from "react";
import { parseDashboardApiPath } from "shared/enterprise";
import { useAgentPanel } from "@/components/Agent/AgentPanelContext";
import { AssistantBubble } from "@/enterprise/components/AIChat/AIChatPrimitives";
import Button from "@/ui/Button";
import Text from "@/ui/Text";
import DashboardBuilderRail from "./DashboardBuilderRail";
import { useDashboardBuilderChat } from "./useDashboardBuilderChat";

// A parked edit to the draft's content; publishing, discarding and writes elsewhere get the standard card.
const isDraftEdit = ({ method, path }: { method: string; path: string }) =>
  parseDashboardApiPath(path)?.draft === "edit" && method !== "DELETE";

// The dashboard's AI Assistant on a saved dashboard: it answers and filters while viewing, and edits the draft in edit mode.
export default function DashboardAssistantRail({
  dashboardId,
  mode,
  message = null,
  onMessageSent,
  onDraftChange,
  onClose,
  onApplyInEditMode,
  confirmActionId,
  onConfirmed,
  embedded = false,
  beside = 0,
  besideLeft = 0,
}: {
  dashboardId: string;
  mode: "ask" | "build";
  // Sent as soon as it is set, e.g. a comment thread passed over with Send to AI.
  message?: { text: string } | null;
  onMessageSent?: () => void;
  onDraftChange: () => void;
  onClose?: () => void;
  // Ask mode: a change to the dashboard was approved; the page switches to edit mode to make it.
  onApplyInEditMode?: (actionId: string) => void;
  // Edit mode: the change approved while viewing, confirmed once the conversation has loaded.
  confirmActionId?: string | null;
  onConfirmed?: () => void;
  // Inside the editor's panel rather than docked to the page.
  embedded?: boolean;
  // Width of a panel docked to its right.
  beside?: number;
  // Width of a panel docked to its left.
  besideLeft?: number;
}) {
  const { rail, send, loading, ready } = useDashboardBuilderChat(
    dashboardId,
    onDraftChange,
    undefined,
    mode,
  );
  // Waits for a reply in progress, and hands the message back so a reopen cannot resend it.
  useEffect(() => {
    if (!message || loading || !ready) return;
    send(message.text);
    onMessageSent?.();
  }, [message, loading, ready, send, onMessageSent]);
  const { confirmPrompt, onDecide } = rail;
  useEffect(() => {
    if (
      !confirmActionId ||
      loading ||
      !ready ||
      confirmPrompt?.actionId !== confirmActionId ||
      confirmPrompt.resolved
    )
      return;
    onDecide("confirm");
    onConfirmed?.();
  }, [confirmActionId, loading, ready, confirmPrompt, onDecide, onConfirmed]);
  const { docked } = useAgentPanel();
  const builderRail = (
    <DashboardBuilderRail
      {...rail}
      hint={
        mode === "ask"
          ? "Filter changes go to the draft."
          : "Edits stay in the draft until you publish."
      }
      empty={
        mode === "ask"
          ? "Ask about this dashboard or change its filters. If you ask for a content change, I'll check with you before switching to edit mode."
          : "Describe a change and I'll make it in this draft. Nothing is published until you publish."
      }
      confirmCard={
        mode === "ask" && onApplyInEditMode
          ? (prompt) =>
              isDraftEdit(prompt) ? (
                <AssistantBubble variant="artifact">
                  <Flex direction="column" gap="2">
                    <Text size="sm" weight="medium">
                      This changes the dashboard content
                    </Text>
                    <Text size="sm" color="text-low">
                      You&apos;ll switch to edit mode. Viewers keep seeing the
                      published version until you publish.
                    </Text>
                    <Flex gap="2">
                      <Button
                        size="sm"
                        disabled={loading}
                        onClick={() => onApplyInEditMode(prompt.actionId)}
                      >
                        Edit and apply
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={loading}
                        onClick={() => onDecide("cancel")}
                      >
                        Cancel
                      </Button>
                    </Flex>
                  </Flex>
                </AssistantBubble>
              ) : null
          : undefined
      }
      onClose={onClose}
      embedded={embedded}
      beside={beside}
      besideLeft={besideLeft}
    />
  );
  // Embedded or docked, the rail places itself; otherwise it sits under the header.
  if (embedded || docked) return builderRail;
  return (
    <Flex
      position="fixed"
      top="var(--page-top-offset)"
      right="0"
      bottom="0"
      style={{ zIndex: 10 }}
    >
      {builderRail}
    </Flex>
  );
}
