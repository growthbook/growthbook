import { ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import Heading from "@/ui/Heading";

// A titled part of the overview that sits on the page itself, not in a card.
export default function OverviewSection({
  title,
  actions,
  headingGap = "1",
  className,
  children,
}: {
  title: ReactNode;
  actions?: ReactNode;
  headingGap?: "1" | "2";
  className?: string;
  children: ReactNode;
}) {
  return (
    <Box mb="4" className={className}>
      <Flex
        align="center"
        justify="between"
        wrap="wrap"
        gapX="4"
        minHeight="32px"
        mb={headingGap}
      >
        <Heading as="h4" size="md" mb="0">
          {title}
        </Heading>
        {actions}
      </Flex>
      {children}
    </Box>
  );
}
