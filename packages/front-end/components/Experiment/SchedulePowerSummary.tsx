import { Flex } from "@radix-ui/themes";
import { pluralize } from "shared/util";
import { LabelValueBadge } from "@/components/PowerCalculation/Flow/PopulationBadges";
import {
  formatPercent,
  MAX_POWER_DAYS,
} from "@/components/PowerCalculation/Flow/powerFlowUtils";
import { SchedulePowerEstimate } from "@/components/PowerCalculation/Flow/useSchedulePowerEstimate";

export default function SchedulePowerSummary({
  estimate,
}: {
  estimate: SchedulePowerEstimate;
}) {
  const { days, users, targetMDEs } = estimate;
  return (
    <Flex gap="2" wrap="wrap">
      <LabelValueBadge
        label="Estimate"
        value={
          days !== null
            ? `About ${pluralize(days, "day")}`
            : `More than ${MAX_POWER_DAYS} days`
        }
      />
      {users !== null ? (
        <LabelValueBadge label="Units" value={users.toLocaleString()} />
      ) : null}
      {targetMDEs ? (
        <LabelValueBadge
          label={targetMDEs[0] === targetMDEs[1] ? "Target MDE" : "Target MDEs"}
          value={
            targetMDEs[0] === targetMDEs[1]
              ? formatPercent(targetMDEs[0])
              : `${formatPercent(targetMDEs[0])} to ${formatPercent(targetMDEs[1])}`
          }
        />
      ) : null}
    </Flex>
  );
}
