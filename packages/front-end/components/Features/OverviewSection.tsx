import { ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import Heading from "@/ui/Heading";

export default function OverviewSection({
  title,
  titleAddon,
  actions,
  headingGap = "1",
  className,
  children,
}: {
  title: ReactNode;
  /** Beside the title, outside its heading, such as a short summary. */
  titleAddon?: ReactNode;
  actions?: ReactNode;
  headingGap?: "1" | "2";
  className?: string;
  children: ReactNode;
}) {
  return (
    <Box mb="6" className={className}>
      <Flex
        align="center"
        justify="between"
        wrap="wrap"
        gapX="4"
        minHeight="32px"
        mb={headingGap}
      >
        {titleAddon ? (
          <Flex align="baseline" gap="3" minWidth="0">
            <Heading as="h4" size="md" mb="0">
              {title}
            </Heading>
            {titleAddon}
          </Flex>
        ) : (
          <Heading as="h4" size="md" mb="0">
            {title}
          </Heading>
        )}
        {actions}
      </Flex>
      {children}
    </Box>
  );
}
