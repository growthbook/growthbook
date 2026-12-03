import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import {
  PiArrowsInSimple,
  PiArrowsOutSimple,
  PiChartLine,
  PiChartLineUp,
  PiFlag,
  PiFlask,
  PiPlus,
  PiSparkle,
  PiX,
} from "react-icons/pi";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import { RadixTheme } from "@/services/RadixTheme";
import AgentConversation, {
  AgentComposer,
  StarterPromptGrid,
  type StarterPrompt,
} from "@/components/Agent/AgentConversation";
import { useAgentConversation } from "@/components/Agent/useAgentConversation";
import {
  AGENT_PANEL_PORTAL_Z_INDEX,
  AGENT_PANEL_Z_INDEX,
} from "./agentPanelZIndex";
import LegacyChatHistory from "./LegacyChatHistory";

const STARTER_PROMPTS: StarterPrompt[] = [
  {
    prompt: "Help me understand and analyze my product metrics",
    Icon: PiChartLine,
  },
  {
    prompt: "Show me how my recently started experiments are going",
    Icon: PiChartLineUp,
  },
  { prompt: "Help me create a Feature Flag", Icon: PiFlag },
  { prompt: "Help me create an experiment", Icon: PiFlask },
];
const STARTER_PROMPT_TEXTS = STARTER_PROMPTS.map((p) => p.prompt);

interface LegacyAgentPanelProps {
  open: boolean;
  /** When true, the panel renders at a wider width to give the chat more focus. */
  expanded?: boolean;
  onClose: () => void;
  onToggleExpanded?: () => void;
}

function LegacyIntro({
  expanded,
  onPick,
}: {
  expanded: boolean;
  onPick: (prompt: string) => void;
}) {
  return (
    <Flex
      direction="column"
      gap="5"
      style={{
        alignSelf: "flex-start",
        width: expanded ? "100%" : "min(640px, 100%)",
      }}
    >
      <Box
        p="4"
        style={{
          border: "1px solid var(--violet-a3)",
          borderRadius: "var(--radius-3)",
          background: "var(--gray-a2)",
        }}
      >
        <Flex direction="column" gap="3">
          <Text size="md" weight="semibold">
            Hey there! 👋
          </Text>
          <Text size="md" color="text-mid">
            I&apos;m your AI Assistant. I have access to your experiments,
            Feature Flags, metrics, and database schemas. Let me know what
            you&apos;d like to build or explore today!
          </Text>
        </Flex>
      </Box>
      <Flex direction="column" gap="2">
        <Heading as="h3" size="xs" color="text-low">
          Suggestions
        </Heading>
        <StarterPromptGrid
          prompts={STARTER_PROMPTS}
          columns={expanded ? "2" : "1"}
          onPick={onPick}
        />
      </Flex>
    </Flex>
  );
}

/** The floating panel of the old shell, over the header. */
export default function LegacyAgentPanel({
  open,
  expanded = false,
  onClose,
  onToggleExpanded,
}: LegacyAgentPanelProps) {
  const conversation = useAgentConversation({ open, scrollEnabled: open });
  const {
    conversationId,
    scrollContainerRef,
    handleScroll,
    handleNewChat,
    handleSelectConversation,
    handleStarterPrompt,
  } = conversation;

  // Below this width the left sidebar collapses (see TopNav.module.scss
  // `@media (max-width: 1180px)`), so the docked expanded panel must run to
  // the left edge instead of clearing the 240px sidebar.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  // Portaled to body so the panel stacks against body-portaled page controls
  // instead of being sealed inside the root theme's stacking context. Tradeoff:
  // #portal-root stays sealed, so legacy modals render under an open panel.
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);
  useEffect(() => setPortalHost(document.body), []);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(max-width: 1180px)");
    const update = () => setSidebarCollapsed(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  if (!open || !portalHost) return null;

  const panel = (
    <Box
      role="dialog"
      aria-label="GrowthBook AI assistant"
      style={{
        position: "fixed",
        right: 0,
        top: 0,
        bottom: 0,
        // Right-anchored, overlapping the navbar. Expanded grows to ~90% of the
        // main content region (100vw minus the 240px sidebar, or full width when
        // the sidebar is collapsed) so a sliver of the page stays visible
        // behind it; collapsed is a lightweight right-edge overlay. Width
        // animates between the two states.
        left: "auto",
        width: expanded
          ? `calc((100vw - ${sidebarCollapsed ? 0 : 240}px) * 0.9)`
          : "min(400px, 100vw)",
        background: "var(--color-background)",
        borderLeft: "1px solid var(--gray-a3)",
        boxShadow: "-8px 0 24px var(--black-a4)",
        display: "flex",
        flexDirection: "column",
        zIndex: AGENT_PANEL_Z_INDEX,
        transition: "width 220ms cubic-bezier(0.4, 0, 0.2, 1)",
      }}
    >
      {/* Header */}
      <Flex
        align="center"
        justify="between"
        px="4"
        py="3"
        style={{
          borderBottom: "1px solid var(--gray-a3)",
          background: "var(--color-panel-solid)",
        }}
      >
        <Flex align="center" gap="3">
          <Flex
            align="center"
            justify="center"
            style={{
              width: 32,
              height: 32,
              flexShrink: 0,
              background: "var(--violet-a4)",
              borderRadius: "999px",
            }}
          >
            <PiSparkle size={16} color="var(--violet-11)" />
          </Flex>
          <Heading as="h2" size="xs">
            AI Assistant
          </Heading>
        </Flex>
        <Flex align="center" gap="3">
          <LegacyChatHistory
            activeConversationId={conversationId}
            onSelect={handleSelectConversation}
          />
          <IconButton
            type="button"
            variant="ghost"
            size="1"
            onClick={handleNewChat}
            title="Start new conversation"
            aria-label="Start new conversation"
          >
            <PiPlus size={18} />
          </IconButton>
          {onToggleExpanded && (
            <IconButton
              type="button"
              variant="ghost"
              size="1"
              onMouseDown={(event) => event.preventDefault()}
              onClick={onToggleExpanded}
              title={expanded ? "Minimize panel" : "Maximize panel"}
              aria-label={
                expanded ? "Minimize agent panel" : "Maximize agent panel"
              }
            >
              {expanded ? (
                <PiArrowsInSimple size={18} />
              ) : (
                <PiArrowsOutSimple size={18} />
              )}
            </IconButton>
          )}
          <IconButton
            type="button"
            variant="ghost"
            size="1"
            onClick={onClose}
            title="Close"
            aria-label="Close agent panel"
          >
            <PiX size={18} />
          </IconButton>
        </Flex>
      </Flex>

      {/* Messages */}
      <Box
        ref={scrollContainerRef}
        onScroll={handleScroll}
        style={{ flex: 1, overflowY: "auto", padding: "20px" }}
      >
        <Flex direction="column" gap="3">
          <AgentConversation
            conversation={conversation}
            intro={
              <LegacyIntro expanded={expanded} onPick={handleStarterPrompt} />
            }
            portalZIndex={AGENT_PANEL_PORTAL_Z_INDEX}
          />
        </Flex>
      </Box>

      {/* Input */}
      <AgentComposer
        conversation={conversation}
        quickSuggestions={STARTER_PROMPT_TEXTS}
      />
    </Box>
  );

  return createPortal(<RadixTheme>{panel}</RadixTheme>, portalHost);
}
