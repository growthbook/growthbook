import React from "react";
import PylonChatVisibility from "@/components/Auth/PylonChatVisibility";
import { useUser } from "@/services/UserContext";
import AgentPanel from "./AgentPanel";
import { useAgentPanel } from "./AgentPanelContext";

export default function AgentLauncher() {
  const { available, open } = useAgentPanel();
  const { userId, organization } = useUser();

  if (!available) return null;

  return (
    <>
      <AgentPanel
        // Remount on org or user switch so the chat hook re-reads its scoped key.
        key={`${organization.id}:${userId}`}
      />
      {/* Keep the live chat widget from overlapping the panel while it's open. */}
      <PylonChatVisibility hidden={open} />
    </>
  );
}
