import { ReactNode } from "react";
import { Flex } from "@radix-ui/themes";
import { getEffectivePowerInputs } from "shared/power";
import { PowerCalculationWithRun } from "shared/types/power-calculation";
import Badge from "@/ui/Badge";
import {
  FocusableTooltip,
  LabelValueBadge,
  MeasuredOnBadge,
  PopulationSourceBadge,
} from "./PopulationBadges";
import { formatInteger, hasOverrides } from "./powerFlowUtils";

export default function PopulationSummary({
  calc,
  action,
}: {
  calc: PowerCalculationWithRun;
  action?: ReactNode;
}) {
  const { usersPerWeek } = getEffectivePowerInputs(calc);
  const unitsPerWeek =
    usersPerWeek === undefined ? "Not set" : formatInteger(usersPerWeek);
  const edited = hasOverrides(calc);

  return (
    <Flex align="center" justify="between" gap="3">
      <Flex align="center" gap="2" wrap="wrap">
        <PopulationSourceBadge calc={calc} />
        {calc.overrides.usersPerWeek !== undefined && calc.measured ? (
          <FocusableTooltip
            content={`Measured ${formatInteger(calc.measured.usersPerWeek)}`}
          >
            <LabelValueBadge label="Units/week" value={unitsPerWeek} />
          </FocusableTooltip>
        ) : (
          <LabelValueBadge label="Units/week" value={unitsPerWeek} />
        )}
        <MeasuredOnBadge />
        {edited ? <Badge color="amber" label="Edited" /> : null}
      </Flex>
      <Flex align="center" gap="3" flexShrink="0">
        {action}
      </Flex>
    </Flex>
  );
}
