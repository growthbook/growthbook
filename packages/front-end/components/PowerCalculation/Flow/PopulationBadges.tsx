import { ReactNode } from "react";
import { Flex } from "@radix-ui/themes";
import { POWER_CALCULATION_LOOKBACK_WEEKS } from "shared/power";
import { PowerCalculationInterface } from "shared/types/power-calculation";
import Badge from "@/ui/Badge";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import { usePopulationInfo } from "./PopulationSentence";

export function LabelValueBadge({
  label,
  value,
  title,
  tabIndex,
}: {
  label: string;
  value: ReactNode;
  title?: string;
  // Set when the badge is a tooltip trigger, so keyboard users can reach it.
  tabIndex?: number;
}) {
  return (
    <Badge
      color="gray"
      title={title}
      tabIndex={tabIndex}
      label={
        <Flex align="center" gap="1">
          <Text color="text-mid">{label}</Text>
          <Text weight="medium" color="text-high">
            {value}
          </Text>
        </Flex>
      }
    />
  );
}

export function PopulationSourceBadge({
  calc,
}: {
  calc: Pick<PowerCalculationInterface, "population" | "datasourceId">;
}) {
  const { name, filterCount, description } = usePopulationInfo(
    calc.population,
    calc.datasourceId,
  );
  return (
    <Tooltip content={description}>
      <LabelValueBadge
        tabIndex={0}
        label="Source"
        value={
          <>
            {name}
            {filterCount ? (
              <Text color="text-low" weight="regular">
                {" "}
                {filterCount} {filterCount === 1 ? "filter" : "filters"}
              </Text>
            ) : null}
          </>
        }
      />
    </Tooltip>
  );
}

export function MeasuredOnBadge() {
  return (
    <LabelValueBadge
      label="Measured on"
      value={`last ${POWER_CALCULATION_LOOKBACK_WEEKS} weeks`}
    />
  );
}
