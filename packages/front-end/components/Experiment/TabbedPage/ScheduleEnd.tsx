import { Flex } from "@radix-ui/themes";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import Text from "@/ui/Text";
import { InfoTip } from "./SetupFieldRow";
import { dataDrivenEnd, fixedEndCountdown } from "./statusSchedule";

// The schedule panel's "Ends" value: a fixed end with its countdown, or a
// data-driven one with its limits.
export default function ScheduleEnd({
  experiment,
  fallback,
  identifierType,
}: {
  experiment: ExperimentInterfaceStringDates;
  // What the row reads for any other end.
  fallback: string;
  // What a sample size counts, e.g. "anonymous_id"; null when unknown.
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
  const sampleSize =
    experiment.statusUpdateSchedule?.endCondition?.type === "sample-size";
  return (
    <Flex direction="column" gap="1">
      <Flex align="center" gap="1">
        <Text color="text-high">
          {end.label}
          {sampleSize && identifierType ? (
            <>
              {" "}
              (<Text mono>{identifierType}</Text>)
            </>
          ) : null}
        </Text>
        {end.limits ? <InfoTip content={end.limits} /> : null}
      </Flex>
      {end.reached ? (
        <Text size="sm" color="text-mid">
          {end.reached}
        </Text>
      ) : null}
    </Flex>
  );
}
