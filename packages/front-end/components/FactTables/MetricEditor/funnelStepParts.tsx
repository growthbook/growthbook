import { ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiArrowDownBold } from "react-icons/pi";
import { FunnelStep } from "shared/types/fact-table";
import Avatar from "@/ui/Avatar";
import { PART_ICON_SIZE, PartDivider } from "./cardLayout";

export function FunnelThenDivider() {
  return (
    <PartDivider label="then">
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
      {/* Hangs in the gutter, so every step's number lines up. */}
      {before ? <Box ml="-22px">{before}</Box> : null}
      <Avatar size="sm">{index + 1}</Avatar>
      {name}
    </Flex>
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
