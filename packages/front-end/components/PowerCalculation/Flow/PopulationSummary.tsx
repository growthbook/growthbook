import { ReactNode } from "react";
import { Flex } from "@radix-ui/themes";
import { getEffectivePowerInputs } from "shared/power";
import { PowerCalculationInterface } from "shared/types/power-calculation";
import Badge from "@/ui/Badge";
import Tooltip from "@/ui/Tooltip";
import {
  usePopulationDescription,
  usePopulationSource,
} from "./PopulationSentence";
import { formatInteger } from "./powerFlowUtils";

// The line that says whose traffic the result is based on: where the users
// come from, how many a week, and over what period.
export default function PopulationSummary({
  calc,
  action,
}: {
  calc: PowerCalculationInterface;
  // E.g. the link to the inputs screen.
  action?: ReactNode;
}) {
  const source = usePopulationSource(calc.population, calc.datasourceId);
  const description = usePopulationDescription(
    calc.population,
    calc.datasourceId,
  );

  const { usersPerWeek } = getEffectivePowerInputs(calc);
  const edited =
    calc.overrides.usersPerWeek !== undefined ||
    Object.keys(calc.overrides.metrics ?? {}).length > 0;

  return (
    <Flex align="center" justify="between" gap="3">
      <Flex align="center" gap="2" wrap="wrap">
        <Tooltip content={description}>
          <Badge
            color="gray"
            label={
              <span>
                {source.name}
                {source.filterCount ? (
                  <span style={{ color: "var(--gray-10)" }}>
                    {" "}
                    {source.filterCount}
                  </span>
                ) : null}
              </span>
            }
          />
        </Tooltip>
        <Badge
          color="gray"
          label={`${formatInteger(usersPerWeek)} users/week`}
          title={
            calc.overrides.usersPerWeek !== undefined && calc.measured
              ? `Measured ${formatInteger(calc.measured.usersPerWeek)}`
              : undefined
          }
        />
        <Badge color="gray" label="Measured on last 8 weeks" />
        {edited ? <Badge color="amber" label="Edited" /> : null}
      </Flex>
      <Flex align="center" gap="3" flexShrink="0">
        {action}
      </Flex>
    </Flex>
  );
}
