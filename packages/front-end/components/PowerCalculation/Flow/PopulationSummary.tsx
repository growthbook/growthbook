import { ReactNode } from "react";
import { Flex } from "@radix-ui/themes";
import { getEffectivePowerInputs } from "shared/power";
import { PowerCalculationInterface } from "shared/types/power-calculation";
import Badge from "@/ui/Badge";
import {
  BadgeWithTooltip,
  LabelValueBadge,
  MeasuredOnBadge,
  PopulationSourceBadge,
} from "./PopulationBadges";
import { formatInteger, hasOverrides } from "./powerFlowUtils";

export default function PopulationSummary({
  calc,
  action,
}: {
  calc: PowerCalculationInterface;
  action?: ReactNode;
}) {
  const { usersPerWeek } = getEffectivePowerInputs(calc);
  const edited = hasOverrides(calc);

  return (
    <Flex align="center" justify="between" gap="3">
      <Flex align="center" gap="2" wrap="wrap">
        <PopulationSourceBadge calc={calc} />
        {calc.overrides.usersPerWeek !== undefined && calc.measured ? (
          <BadgeWithTooltip
            content={`Measured ${formatInteger(calc.measured.usersPerWeek)}`}
          >
            <LabelValueBadge
              label="Users/week"
              value={formatInteger(usersPerWeek)}
            />
          </BadgeWithTooltip>
        ) : (
          <LabelValueBadge
            label="Users/week"
            value={formatInteger(usersPerWeek)}
          />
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
