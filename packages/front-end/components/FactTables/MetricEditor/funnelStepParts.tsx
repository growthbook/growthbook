import { ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiArrowDownBold } from "react-icons/pi";
import { FunnelStep } from "shared/types/fact-table";
import Avatar from "@/ui/Avatar";
import Frame from "@/ui/Frame";
import { PART_ICON_SIZE, PartDivider } from "./cardLayout";

export function FunnelThenDivider() {
  return (
    <PartDivider label="then" iconOnly>
      <PiArrowDownBold size={PART_ICON_SIZE} />
    </PartDivider>
  );
}

// `name` is the step's name, or the field that edits it.
export function FunnelStepTitle({
  index,
  name,
  before,
}: {
  index: number;
  name: ReactNode;
  before?: ReactNode;
}) {
  return (
    <Flex align="center" gap="2" minWidth="0">
      {before}
      <Avatar size="sm">{index + 1}</Avatar>
      {name}
    </Flex>
  );
}

// Opaque, so a dragged card hides what it passes over.
export function FunnelStepCard({ children }: { children: ReactNode }) {
  return (
    <Frame mb="0" px="5" py="2" style={{ backgroundColor: "var(--gray-2)" }}>
      {children}
    </Frame>
  );
}

// Between step cards, outside them.
export function FunnelStepGap() {
  return (
    <Box my="2">
      <FunnelThenDivider />
    </Box>
  );
}

export function conversionWindowEnd(index: number) {
  return index === 0 ? "of exposure" : "of the nearest required prior step";
}

export function conversionWindowText(step: FunnelStep, index: number) {
  if (!step.conversionWindow) return null;
  const { value, unit } = step.conversionWindow;
  return `Within ${value} ${unit} ${conversionWindowEnd(index)}`;
}
