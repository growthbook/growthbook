import { ReactNode } from "react";
import { Flex } from "@radix-ui/themes";
import { POWER_CALCULATION_LOOKBACK_WEEKS } from "shared/power";
import { pluralize } from "shared/util";
import { PowerCalculationInterface } from "shared/types/power-calculation";
import Badge from "@/ui/Badge";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import { usePopulationInfo } from "./PopulationSentence";
import styles from "./PowerFlow.module.scss";

export function LabelValueBadge({
  label,
  value,
}: {
  label: string;
  value: ReactNode;
}) {
  return (
    <Badge
      color="gray"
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

// The tooltip hands hover and focus to its child, and a badge is not a tab stop.
export function FocusableTooltip({
  content,
  children,
}: {
  content: ReactNode;
  children: ReactNode;
}) {
  return (
    <Tooltip content={content}>
      <span tabIndex={0} className={styles.tooltipTrigger}>
        {children}
      </span>
    </Tooltip>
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
    <FocusableTooltip content={description}>
      <LabelValueBadge
        label="Source"
        value={
          <>
            {name}
            {filterCount ? (
              <Text color="text-low" weight="regular">
                {" "}
                {pluralize(filterCount, "filter")}
              </Text>
            ) : null}
          </>
        }
      />
    </FocusableTooltip>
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
