import clsx from "clsx";
import { PiSparkleBold } from "react-icons/pi";
import Button from "@/ui/Button";
import {
  useAgentPanel,
  useAgentPanelBesidePage,
} from "@/components/Agent/AgentPanelContext";
import styles from "./AiAssistantButton.module.scss";

export default function AiAssistantButton({
  className,
}: {
  /**
   * Applied to a wrapper, for the header's optical alignment
   * (TopNav.module.scss).
   */
  className?: string;
}) {
  const {
    available: agentAvailable,
    open: panelOpen,
    pageAssistant,
    togglePanel: toggleAgentPanel,
  } = useAgentPanel();
  const agentOpen = pageAssistant ? pageAssistant.open : panelOpen;
  const besidePanel = useAgentPanelBesidePage();

  if (!agentAvailable || pageAssistant?.label === null) return null;

  return (
    <span
      className={clsx(
        styles.wrapper,
        besidePanel && styles.besidePanel,
        className,
      )}
    >
      <Button
        variant="ghost"
        color="gray"
        size="sm"
        className={clsx(
          styles.fades,
          agentOpen && styles.panelOpen,
          besidePanel && styles.besidePanel,
        )}
        // Where focus goes back to as the panel closes (AgentPanel.tsx).
        data-ai-assistant-trigger
        icon={<PiSparkleBold />}
        onClick={toggleAgentPanel}
        aria-label={
          pageAssistant
            ? `${agentOpen ? "Close" : "Open"} ${pageAssistant.label}`
            : agentOpen
              ? "Close GrowthBook AI assistant"
              : "Open GrowthBook AI assistant"
        }
        aria-pressed={agentOpen}
      >
        {pageAssistant?.label ?? "AI Assistant"}
      </Button>
    </span>
  );
}
