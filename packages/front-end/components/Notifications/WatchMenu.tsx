import { useState } from "react";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import type { IconType } from "react-icons";
import { PiBell, PiBellFill, PiBellSlash, PiCheck } from "react-icons/pi";
import {
  type WatchedEntityType,
  type WatchLevel,
  watchLevels,
} from "shared/validators";
import { isDefined } from "shared/util";
import { useUser } from "@/services/UserContext";
import { useWatching } from "@/services/WatchProvider";
import useApi from "@/hooks/useApi";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/ui/DropdownMenu";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import { useNotificationCenter } from "./useNotificationCenter";
import { useResolveNotificationsAbout } from "./useResolveNotificationsAbout";
import { useSetWatchLevel } from "./useSetWatchLevel";

const LEVELS: Record<
  WatchLevel,
  { label: string; description: string; tooltip: string; Icon: IconType }
> = {
  watching: {
    label: "Watching",
    description: "Changes to it, and anything that involves you",
    tooltip: "Watching",
    Icon: PiBellFill,
  },
  involved: {
    label: "Only when I’m involved",
    description: "Review requests, mentions and drafts you work on",
    tooltip: "Not watching",
    Icon: PiBell,
  },
  muted: {
    label: "Muted",
    description: "No email or Slack, even when you’re involved",
    tooltip: "Muted",
    Icon: PiBellSlash,
  },
};

const UNKNOWN = { tooltip: "Notifications", Icon: PiBell };

const NAMES_SHOWN = 5;

function Menu({ type, id }: { type: WatchedEntityType; id: string }) {
  const setWatchLevel = useSetWatchLevel(type, id);
  const { users } = useUser();
  const { isWatching, refreshWatching } = useWatching();
  const [open, setOpen] = useState(false);
  const { data, mutate } = useApi<{ level: WatchLevel; watcherIds: string[] }>(
    `/notifications/watching/${type}/${encodeURIComponent(id)}`,
  );
  useResolveNotificationsAbout({ type, id });

  const level = data?.level ?? (isWatching(type, id) ? "watching" : null);
  const names = (data?.watcherIds ?? [])
    .map((userId) => users.get(userId))
    .filter(isDefined)
    .map((u) => u.name || u.email);
  const more = names.length - NAMES_SHOWN;
  const { tooltip, Icon } = level ? LEVELS[level] : UNKNOWN;

  const choose = async (chosen: WatchLevel) => {
    if (chosen !== level) {
      await setWatchLevel(chosen);
      await mutate();
      refreshWatching();
    }
    setOpen(false);
  };

  return (
    <Tooltip content={tooltip} enabled={!open}>
      <Flex as="span">
        <DropdownMenu
          trigger={
            <IconButton
              variant="ghost"
              color="gray"
              radius="full"
              size="3"
              highContrast
              aria-label={level ? `Notifications: ${tooltip}` : tooltip}
              // Its vertical outset stays, as on the menu button beside it.
              style={{ marginLeft: 0, marginRight: 0 }}
            >
              <Icon size={18} />
            </IconButton>
          }
          open={open}
          onOpenChange={setOpen}
          menuPlacement="end"
          variant="soft"
        >
          <DropdownMenuLabel>Notify me</DropdownMenuLabel>
          {watchLevels.map((l) => (
            <DropdownMenuItem
              key={l}
              keepOpenWhileLoading
              onClick={() => choose(l)}
              style={{ height: "auto", padding: "6px 12px" }}
            >
              <Flex gap="2" align="start">
                <Box width="16px" flexShrink="0" pt="2px">
                  {l === level && <PiCheck size={16} aria-label="Selected" />}
                </Box>
                <Box>
                  <Text as="div" weight="medium">
                    {LEVELS[l].label}
                  </Text>
                  <Text as="div" size="sm" color="text-mid">
                    {LEVELS[l].description}
                  </Text>
                </Box>
              </Flex>
            </DropdownMenuItem>
          ))}
          {names.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <Box px="3" py="1" maxWidth="300px">
                <Text as="div" size="sm" color="text-mid">
                  Watched by {names.slice(0, NAMES_SHOWN).join(", ")}
                  {more > 0 ? ` and ${more} more` : ""}
                </Text>
              </Box>
            </>
          )}
        </DropdownMenu>
      </Flex>
    </Tooltip>
  );
}

// An item's bell, on its own page. Opening the page also reads its updates.
export default function WatchMenu(props: {
  type: WatchedEntityType;
  id: string;
}) {
  return useNotificationCenter() ? <Menu {...props} /> : null;
}
