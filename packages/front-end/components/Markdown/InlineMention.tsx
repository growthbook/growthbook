import { ReactNode } from "react";
import { Flex } from "@radix-ui/themes";
import { PiUsersBold } from "react-icons/pi";
import Avatar from "@/ui/Avatar";
import Badge from "@/ui/Badge";
import MentionChip from "@/ui/MentionChip";
import Text from "@/ui/Text";
import UserAvatar from "@/components/Avatar/UserAvatar";
import { useUser } from "@/services/UserContext";
import type { MentionType } from "./mentions";

function Card({
  avatar,
  name,
  detail,
  children,
}: {
  avatar: ReactNode;
  name: string;
  detail: string;
  children?: ReactNode;
}) {
  return (
    <Flex direction="column" gap="2">
      <Flex align="center" gap="2" minWidth="0">
        {avatar}
        <Flex direction="column" minWidth="0">
          <Text size="sm" weight="semibold" truncate>
            {name}
          </Text>
          <Text size="sm" color="text-mid" truncate>
            {detail}
          </Text>
        </Flex>
      </Flex>
      {children}
    </Flex>
  );
}

export default function InlineMention({
  type,
  id,
  hoverOnly,
  children,
}: {
  type: MentionType;
  id: string;
  hoverOnly?: boolean;
  children: ReactNode;
}) {
  const { users, teams } = useUser();

  let card: ReactNode = null;
  if (type === "user") {
    const user = users.get(id);
    const userTeams = (teams ?? []).filter((t) =>
      t.members?.some((m) => m.id === id),
    );
    if (user) {
      card = (
        <Card
          avatar={
            <UserAvatar
              name={user.name || user.email}
              size="md"
              variant="soft"
            />
          }
          name={user.name || user.email}
          detail={user.email}
        >
          {userTeams.length > 0 && (
            <Flex gap="1" wrap="wrap">
              {userTeams.map((t) => (
                <Badge key={t.id} label={t.name} color="gray" size="xs" />
              ))}
            </Flex>
          )}
        </Card>
      );
    }
  } else {
    const team = (teams ?? []).find((t) => t.id === id);
    if (team) {
      const count = team.members?.length ?? 0;
      card = (
        <Card
          avatar={
            <Avatar size="md" variant="soft">
              <PiUsersBold />
            </Avatar>
          }
          name={team.name}
          detail={`Team · ${count} ${count === 1 ? "member" : "members"}`}
        />
      );
    }
  }

  return (
    <MentionChip card={card} hoverOnly={hoverOnly}>
      {children}
    </MentionChip>
  );
}
