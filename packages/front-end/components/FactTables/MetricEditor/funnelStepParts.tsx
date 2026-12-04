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
