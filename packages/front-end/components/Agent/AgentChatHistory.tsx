import { useState, type ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import {
  PiCaretDownBold,
  PiChatCircleDots,
  PiPlus,
  PiSparkleBold,
} from "react-icons/pi";
import Text from "@/ui/Text";
import Button from "@/ui/Button";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/ui/DropdownMenu";
import { AGENT_PANEL_PORTAL_Z_INDEX } from "./AgentPanelContext";
import ConversationHistoryList, {
  HISTORY_MENU_WIDTH,
  useConversationHistory,
} from "./ConversationHistoryList";
import styles from "./AgentChatHistory.module.scss";

interface AgentChatHistoryProps {
  activeConversationId: string;
  /** Switch the panel to a previously persisted conversation. */
  onSelect: (id: string) => void;
  onNewChat: () => void;
  /** No new conversations (e.g. at the usage limit). */
  newChatDisabled?: boolean;
  // Where to list chats from, in place of the global assistant's.
  historyPath?: string;
  // Replaces the header-title trigger; gets the current title.
  trigger?: (title: string) => ReactNode;
  // Gives each chat a delete button; the caller confirms first.
  onDelete?: (id: string) => void;
  // Groups by week and month, with a line between groups, for a short list.
  wideGroups?: boolean;
  // Which edge of the trigger the menu lines up with.
  menuPlacement?: "start" | "end";
}

/**
 * The agent panel header's title: a dropdown to start a new conversation or
 * open a recent one (newest-first). The list is refetched each time the menu
 * opens so freshly persisted chats appear without a manual refresh.
 */
export default function AgentChatHistory({
  activeConversationId,
  onSelect,
  onNewChat,
  newChatDisabled = false,
  historyPath,
  trigger,
  onDelete,
  wideGroups = false,
  menuPlacement = "start",
}: AgentChatHistoryProps) {
  const { conversations, groups, onOpenChange } = useConversationHistory(
    historyPath,
    wideGroups,
  );
  // Closed before a delete, so its confirmation isn't drawn under the menu.
  const [open, setOpen] = useState(false);

  const currentTitle =
    conversations.find((c) => c.conversationId === activeConversationId)
      ?.title || "New Conversation";

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        onOpenChange(o);
      }}
      menuPlacement={menuPlacement}
      menuWidth={HISTORY_MENU_WIDTH}
      menuMaxHeight={420}
      menuZIndex={AGENT_PANEL_PORTAL_Z_INDEX}
      variant="soft"
      trigger={
        trigger?.(currentTitle) ?? (
          // Pulled left by its 12px padding, so its text lines up with the content
          // below.
          <Button
            variant="ghost"
            color="gray"
            size="md"
            icon={<PiCaretDownBold size={12} />}
            iconPosition="right"
            className={styles.titleButton}
            aria-label={`${currentTitle}. Conversations: start a new one or open a recent one`}
            style={{
              maxWidth: "100%",
              // Shifted, not a margin: the app forces ghost buttons'
              // margins to 0 (.rt-Button.rt-variant-ghost, !important).
              position: "relative",
              left: "calc(-1 * var(--space-3))",
              color: "var(--slate-12)",
            }}
          >
            {/* On one line with the title: Button wraps its children, where they'd
            stack. */}
            <Flex as="span" align="center" gap="2" minWidth="0">
              <PiSparkleBold
                size={16}
                aria-hidden="true"
                style={{ flexShrink: 0 }}
              />
              <span
                style={{
                  display: "block",
                  minWidth: 0,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  fontWeight: 500,
                }}
              >
                {currentTitle}
              </span>
            </Flex>
          </Button>
        )
      }
    >
      {/* With no earlier chats, the one open is already new. */}
      {conversations.length ? (
        <>
          <DropdownMenuItem
            onClick={onNewChat}
            disabled={newChatDisabled}
            style={{ padding: "8px 10px" }}
          >
            <Flex align="center" gap="2">
              <PiPlus size={14} aria-hidden="true" />
              New Conversation
            </Flex>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      ) : null}
      <ConversationHistoryList
        groups={groups}
        activeConversationId={activeConversationId}
        onSelect={onSelect}
        dividers={wideGroups}
        onDelete={
          onDelete &&
          ((id) => {
            setOpen(false);
            onDelete(id);
          })
        }
        emptyState={
          <Flex direction="column" align="center" gap="2" px="4" py="6">
            <PiChatCircleDots
              size={24}
              aria-hidden
              style={{ color: "var(--slate-10)" }}
            />
            <Box style={{ color: "var(--slate-12)" }}>
              <Text as="div" align="center" size="md" weight="medium">
                No previous chats
              </Text>
            </Box>
            {/* --slate-11, off the text tokens, so set on the wrapper. */}
            <Box style={{ color: "var(--slate-11)", maxWidth: 240 }}>
              <Text as="div" align="center" size="sm">
                Your conversations will show up here.
              </Text>
            </Box>
          </Flex>
        }
      />
    </DropdownMenu>
  );
}
