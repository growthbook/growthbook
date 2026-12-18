import { ReactNode } from "react";
import { Flex } from "@radix-ui/themes";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";

export default function NotificationSection({
  title,
  filter,
  action,
  children,
}: {
  title: string;
  filter?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Frame mb="0" px="0" py="0" flushOnPhone>
      <Flex align="center" justify="between" gap="3" px="4" pt="3" pb="2">
        <Flex align="center" gap="4">
          <Heading as="h2" size="sm" weight="semibold">
            {title}
          </Heading>
          {filter}
        </Flex>
        {action}
      </Flex>
      {children}
    </Frame>
  );
}
