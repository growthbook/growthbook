import { Flex } from "@radix-ui/themes";
import { useEffect } from "react";
import { useAgentPanel } from "@/components/Agent/AgentPanelContext";
import DashboardBuilderRail from "./DashboardBuilderRail";
import { useDashboardBuilderChat } from "./useDashboardBuilderChat";

// The builder's AI Assistant, docked to the right of a saved dashboard; it edits the draft.
export default function DashboardAssistantRail({
  dashboardId,
  message,
  onMessageSent,
  onDraftChange,
  onClose,
  beside,
  besideLeft,
}: {
  dashboardId: string;
  // Sent as soon as it is set, e.g. a comment thread passed over with Send to AI.
  message: { text: string } | null;
  onMessageSent: () => void;
  onDraftChange: () => void;
  onClose: () => void;
  // Width of a panel docked to its right.
  beside: number;
  // Width of a panel docked to its left.
  besideLeft: number;
}) {
  const { rail, send, loading, ready } = useDashboardBuilderChat(
    dashboardId,
    onDraftChange,
  );
  // Waits for a reply in progress, and hands the message back so a reopen cannot resend it.
  useEffect(() => {
    if (!message || loading || !ready) return;
    send(message.text);
    onMessageSent();
  }, [message, loading, ready, send, onMessageSent]);
  const { docked } = useAgentPanel();
  const builderRail = (
    <DashboardBuilderRail
      {...rail}
      onClose={onClose}
      beside={beside}
      besideLeft={besideLeft}
    />
  );
  // Docked, the rail places itself; otherwise it sits under the header.
  if (docked) return builderRail;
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
