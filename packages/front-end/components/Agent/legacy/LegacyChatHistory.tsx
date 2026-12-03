import { Flex, IconButton } from "@radix-ui/themes";
import { PiChatCircleDots, PiClockCounterClockwise } from "react-icons/pi";
import Text from "@/ui/Text";
import { DropdownMenu } from "@/ui/DropdownMenu";
import ConversationHistoryList, {
  HISTORY_MENU_WIDTH,
  useConversationHistory,
} from "@/components/Agent/ConversationHistoryList";
import { AGENT_PANEL_PORTAL_Z_INDEX } from "./agentPanelZIndex";

/**
 * Clock-icon dropdown in the agent panel header listing the user's recent
 * conversations (newest-first). Selecting one loads it into the panel.
 */
export default function LegacyChatHistory({
  activeConversationId,
  onSelect,
}: {
  activeConversationId: string;
  /** Switch the panel to a previously persisted conversation. */
  onSelect: (id: string) => void;
}) {
  const { groups, onOpenChange } = useConversationHistory();

  return (
    <DropdownMenu
      onOpenChange={onOpenChange}
      menuPlacement="end"
      menuWidth={HISTORY_MENU_WIDTH}
      menuMaxHeight={420}
      menuZIndex={AGENT_PANEL_PORTAL_Z_INDEX}
      variant="soft"
      trigger={
        <IconButton
          type="button"
          variant="ghost"
          size="1"
          title="Chat history"
          aria-label="Chat history"
        >
          <PiClockCounterClockwise size={18} />
        </IconButton>
      }
    >
      <ConversationHistoryList
        groups={groups}
        activeConversationId={activeConversationId}
        onSelect={onSelect}
        emptyState={
          <Flex
            direction="column"
            align="center"
            gap="2"
            px="4"
            py="6"
            style={{ color: "var(--color-text-low)" }}
          >
            <PiChatCircleDots size={22} />
            <Text size="sm" weight="medium" color="text-mid" align="center">
              No previous chats
            </Text>
            <Text size="sm" color="text-low" align="center">
              Your conversations will show up here.
            </Text>
          </Flex>
        }
      />
    </DropdownMenu>
  );
}
