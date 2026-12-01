import { ReactNode } from "react";
import { Flex } from "@radix-ui/themes";
import { getEffectivePowerInputs } from "shared/power";
import { PopulationDataInterface } from "shared/types/population-data";
import { PowerCalculationInterface } from "shared/types/power-calculation";
import ViewAsyncQueriesButton from "@/components/Queries/ViewAsyncQueriesButton";
import useApi from "@/hooks/useApi";
import Badge from "@/ui/Badge";
import Frame from "@/ui/Frame";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import PopulationSentence from "./PopulationSentence";
import { formatInteger } from "./powerFlowUtils";

// The band that says whose traffic the result is based on.
export default function PopulationSummary({
  calc,
  action,
}: {
  calc: PowerCalculationInterface;
  // E.g. the link to the inputs screen.
  action?: ReactNode;
}) {
  const { data } = useApi<{ populationData: PopulationDataInterface | null }>(
    `/population-data/${calc.populationDataId}`,
    { shouldRun: () => !!calc.populationDataId },
  );
  const queries = data?.populationData?.queries?.map((q) => q.query) ?? [];

  const { usersPerWeek } = getEffectivePowerInputs(calc);
  const edited =
    calc.overrides.usersPerWeek !== undefined ||
    Object.keys(calc.overrides.metrics ?? {}).length > 0;

  return (
    <Frame
      px="4"
      py="3"
      mb="0"
      noBackground
      style={{ backgroundColor: "var(--gray-a2)", border: "none" }}
    >
      <Flex align="start" justify="between" gap="4" wrap="wrap">
        <Flex direction="column" gap="1" minWidth="0">
          <Flex align="center" gap="2" wrap="wrap">
            <PopulationSentence
              population={calc.population}
              datasourceId={calc.datasourceId}
            />
            {edited ? <Badge label="Edited" color="amber" /> : null}
          </Flex>
          <Text color="text-mid">
            {formatInteger(usersPerWeek)} users per week
            {calc.overrides.usersPerWeek !== undefined && calc.measured
              ? ` (measured ${formatInteger(calc.measured.usersPerWeek)})`
              : ""}{" "}
            · Measured on the last 8 weeks
          </Text>
        </Flex>
        <Flex align="center" gap="4" flexShrink="0">
          {queries.length ? (
            <ViewAsyncQueriesButton
              queries={queries}
              error={data?.populationData?.error}
              ctaComponent={(onClick) => (
                <Link onClick={onClick}>View queries</Link>
              )}
            />
          ) : null}
          {action}
        </Flex>
      </Flex>
    </Frame>
  );
}
