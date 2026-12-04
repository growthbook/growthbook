import { ReactNode } from "react";
import { Flex } from "@radix-ui/themes";
import { PiArrowDownBold } from "react-icons/pi";
import { FunnelStep } from "shared/types/fact-table";
import Avatar from "@/ui/Avatar";
import { PART_ICON_SIZE, PartDivider, PartGap } from "./cardLayout";

export function FunnelThenDivider() {
  return (
    <PartDivider label="then" iconOnly>
      <PiArrowDownBold size={PART_ICON_SIZE} />
    </PartDivider>
  );
}

// A step's number, and the handle that moves it if it can move.
export function FunnelStepLabel({
  index,
  after,
}: {
  index: number;
  after?: ReactNode;
}) {
  return (
    <Flex align="center" gap="2">
      <Avatar size="sm">{index + 1}</Avatar>
      {after}
    </Flex>
  );
}

export function FunnelStepGap() {
  return (
    <PartGap>
      <FunnelThenDivider />
    </PartGap>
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
