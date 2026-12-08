import { useCallback, type ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiTrash } from "react-icons/pi";
import { datetime, formatShortAgo } from "shared/dates";
import useApi from "@/hooks/useApi";
import Text from "@/ui/Text";
import Button from "@/ui/Button";
import {
  DropdownMenuField,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/ui/DropdownMenu";
import type { ConversationSummary } from "@/enterprise/hooks/useAIChat";
import {
  getConversationGroupLabel,
  getWideGroupLabel,
  groupConversationsByRecency,
  type ConversationGroup,
} from "./chatHistoryUtils";

export const HISTORY_MENU_WIDTH = 300;
// ScrollArea's viewport is max-content sized, so a nowrap title needs a hard cap.
const ITEM_CONTENT_WIDTH = HISTORY_MENU_WIDTH - 48;

/**
 * The user's recent conversations (newest-first), for a history menu. The list
 * is refetched each time the menu opens, via `onOpenChange`, so freshly
 * persisted chats appear without a manual refresh.
 */
export function useConversationHistory(path = "/agent/chat", wide = false) {
  const { data, mutate } = useApi<{ conversations: ConversationSummary[] }>(
    path,
  );
  const conversations = data?.conversations ?? [];
  const groups = groupConversationsByRecency(
    conversations,
    undefined,
    wide ? getWideGroupLabel : getConversationGroupLabel,
  );

  const onOpenChange = useCallback(
    (open: boolean) => {
      if (open) void mutate();
    },
    [mutate],
  );

  return { conversations, groups, onOpenChange };
}

/** A history menu's conversations; selecting one loads it into the panel. */
export default function ConversationHistoryList({
  groups,
  activeConversationId,
  onSelect,
  onDelete,
  dividers = false,
  emptyState,
}: {
  groups: ConversationGroup[];
  activeConversationId: string;
  onSelect: (id: string) => void;
  onDelete?: (id: string) => void;
  // A line between groups.
  dividers?: boolean;
  emptyState: ReactNode;
}) {
  if (groups.length === 0) return <>{emptyState}</>;
  return (
    <>
      {groups.map((group, groupIdx) => (
        <DropdownMenuGroup key={group.label}>
          {dividers && groupIdx > 0 ? <DropdownMenuSeparator /> : null}
          <DropdownMenuLabel
            textSize="sm"
            style={{
              height: "auto",
              padding: "6px 10px 2px",
              marginTop: groupIdx === 0 ? 0 : 6,
            }}
            textStyle={{
              fontSize: 11,
              fontWeight: 500,
              letterSpacing: "0.04em",
              textTransform: "uppercase",
            }}
          >
            {group.label}
          </DropdownMenuLabel>
          {group.conversations.map((conv, idx) => (
            <ConversationItem
              key={conv.conversationId}
              conversation={conv}
              isActive={conv.conversationId === activeConversationId}
              isLastInGroup={idx === group.conversations.length - 1}
              onSelect={onSelect}
              onDelete={onDelete}
            />
          ))}
        </DropdownMenuGroup>
      ))}
    </>
  );
}

function ConversationItem({
  conversation: conv,
  isActive,
  isLastInGroup,
  onSelect,
  onDelete,
}: {
  conversation: ConversationSummary;
  isActive: boolean;
  isLastInGroup: boolean;
  onSelect: (id: string) => void;
  onDelete?: (id: string) => void;
}) {
  const title = conv.title || "Untitled";
  const created = new Date(conv.createdAt);
  const time = (
    <Text
      as="div"
      size="sm"
      color="text-low"
      whiteSpace="nowrap"
      title={datetime(created)}
    >
      {formatShortAgo(created)}
    </Text>
  );

  const item = (
    <DropdownMenuItem
      onClick={() => onSelect(conv.conversationId)}
      style={{
        height: "auto",
        minWidth: 0,
        padding: "8px 8px 8px 10px",
        borderRadius: 0,
        borderBottom: isLastInGroup ? undefined : "1px solid var(--gray-a3)",
        // Inset so the current-chat marker doesn't add width.
        boxShadow: isActive ? "inset 2px 0 0 var(--violet-9)" : undefined,
      }}
    >
      <Flex
        direction="column"
        gap="1"
        style={{ width: ITEM_CONTENT_WIDTH, minWidth: 0 }}
      >
        <Flex align="center" gap="2" style={{ minWidth: 0 }}>
          <Box style={{ flex: 1, minWidth: 0 }}>
            <Text
              as="div"
              size="md"
              weight={isActive ? "semibold" : "medium"}
              color="text-high"
              truncate
              title={title}
            >
              {title}
            </Text>
          </Box>
          {/* With a delete button, the time sits beside it on the title line, leaving room for it. */}
          {onDelete ? <Box pr="5">{time}</Box> : null}
        </Flex>
        {conv.preview || !onDelete ? (
          <Flex align="center" gap="2" style={{ minWidth: 0 }}>
            <Box style={{ flex: 1, minWidth: 0 }}>
              <Text as="div" size="sm" color="text-low" truncate>
                {conv.preview}
              </Text>
            </Box>
            {onDelete ? null : time}
          </Flex>
        ) : null}
      </Flex>
    </DropdownMenuItem>
  );
  if (!onDelete) return item;
  // Delete sits beside the item, not inside it, so arrow keys and screen readers reach it.
  return (
    <Box position="relative">
      {item}
      <Box position="absolute" top="2" right="0">
        <DropdownMenuField>
          <Button
            variant="ghost"
            color="gray"
            size="sm"
            aria-label={`Delete ${title}`}
            onClick={() => onDelete(conv.conversationId)}
          >
            <PiTrash aria-hidden />
          </Button>
        </DropdownMenuField>
      </Box>
    </Box>
  );
}
