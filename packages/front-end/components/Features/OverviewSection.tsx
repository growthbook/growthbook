import { ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { QuickEditBlock } from "@/components/Experiment/TabbedPage/QuickEditButton";
import Heading from "@/ui/Heading";

export type SectionEdit = {
  label: string;
  onEdit: () => void;
  blockedReason: string | null;
};

export default function OverviewSection({
  title,
  actions,
  edit = null,
  headingGap = "1",
  className,
  children,
}: {
  title: ReactNode;
  actions?: ReactNode;
  // Opens its editor from anywhere in the section, in place of actions.
  edit?: SectionEdit | null;
  headingGap?: "1" | "2";
  className?: string;
  children: ReactNode;
}) {
  const content = (headingActions: ReactNode) => (
    <>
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
        {headingActions}
      </Flex>
      {children}
    </>
  );
  return (
    <Box mb="6" className={className}>
      {edit ? (
        <QuickEditBlock {...edit}>{content}</QuickEditBlock>
      ) : (
        content(actions)
      )}
    </Box>
  );
}
