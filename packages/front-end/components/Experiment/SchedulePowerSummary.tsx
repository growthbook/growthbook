import { Flex } from "@radix-ui/themes";
import { ReactNode } from "react";
import { PiCalendarBlank, PiHash, PiTarget } from "react-icons/pi";
import {
  formatPercent,
  MAX_POWER_DAYS,
} from "@/components/PowerCalculation/Flow/powerFlowUtils";
import { SchedulePowerEstimate } from "@/components/PowerCalculation/Flow/useSchedulePowerEstimate";
import Badge from "@/ui/Badge";

function Chip({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <Badge
      color="gray"
      variant="soft"
      size="md"
      label={
        <Flex align="center" gap="1">
          {icon}
          {children}
        </Flex>
      }
    />
  );
}

// What the attached power analysis estimates, for reference beside the
// schedule's own fields.
export default function SchedulePowerSummary({
  estimate,
}: {
  estimate: SchedulePowerEstimate;
}) {
  const { days, users, targetMDEs } = estimate;
  return (
    <Flex gap="2" wrap="wrap">
      <Chip icon={<PiCalendarBlank />}>
        {days !== null
          ? `About ${days} days`
          : `More than ${MAX_POWER_DAYS} days`}
      </Chip>
      {users !== null ? (
        <Chip icon={<PiHash />}>{users.toLocaleString()} units</Chip>
      ) : null}
      {targetMDEs ? (
        <Chip icon={<PiTarget />}>
          {targetMDEs[0] === targetMDEs[1]
            ? `Target MDE ${formatPercent(targetMDEs[0])}`
            : `Target MDEs ${formatPercent(targetMDEs[0])} to ${formatPercent(targetMDEs[1])}`}
        </Chip>
      ) : null}
    </Flex>
  );
}
