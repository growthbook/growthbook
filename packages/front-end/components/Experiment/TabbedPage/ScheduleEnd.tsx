import { Flex } from "@radix-ui/themes";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import Text from "@/ui/Text";
import { dataDrivenEnd, fixedEndCountdown } from "./statusSchedule";

export default function ScheduleEnd({
  experiment,
  fallback,
  identifierType,
}: {
  experiment: ExperimentInterfaceStringDates;
  fallback: string;
  identifierType: string | null;
}) {
  const countdown = fixedEndCountdown(experiment, new Date());
  if (countdown) {
    return (
      <Text color="text-high">
        {countdown.date}{" "}
        <Text color="text-mid">({countdown.daysLeft} left)</Text>
      </Text>
    );
  }

  const end = dataDrivenEnd(experiment);
  if (!end) return <Text color="text-high">{fallback}</Text>;
  return (
    <Flex direction="column" gap="1">
      <Text color="text-high">
        {end.label}
        {experiment.statusUpdateSchedule?.endCondition?.type ===
          "sample-size" && identifierType ? (
          <>
            {" "}
            (<Text mono>{identifierType}</Text>)
          </>
        ) : null}
      </Text>
      {end.limits ? (
        <Text size="sm" color="text-mid">
          {end.limits}
        </Text>
      ) : null}
      {end.reached ? (
        <Text size="sm" color="text-mid">
          {end.reached}
        </Text>
      ) : null}
    </Flex>
  );
}
