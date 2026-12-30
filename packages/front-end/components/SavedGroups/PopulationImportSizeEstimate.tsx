import { useState } from "react";
import { isEqual, isNil, omitBy } from "lodash";
import { Box, Flex } from "@radix-ui/themes";
import { formatDistanceStrict } from "date-fns";
import { date, datetime } from "shared/dates";
import { calculateProductAnalyticsDateRange } from "shared/enterprise";
import type { ImportDateRangeRule } from "shared/saved-group-warehouse-imports";
import type { ApiPopulation, ExplorationDateRange } from "shared/validators";
import {
  getPopulationSizeQuery,
  type PopulationSizeEstimate,
} from "@/components/Populations/populationSizeEstimate";
import useExploration from "@/enterprise/components/ProductAnalytics/useExploration";
import LoadingSpinner from "@/components/LoadingSpinner";
import { asSentence } from "@/components/SavedGroups/NewVersionModal";
import Callout from "@/ui/Callout";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";

type SizedImport = {
  population: Pick<ApiPopulation, "id" | "datasource" | "steps">;
  unit: string;
  dateRangeRule: ImportDateRangeRule;
  dateRange: ExplorationDateRange;
  memberLimit: number;
  disabled: boolean;
};

function formatCount(count: number) {
  return count.toLocaleString("en-US");
}

function formatMembers(members: number) {
  return `${formatCount(members)} ${members === 1 ? "member" : "members"}`;
}

function formatDays({
  startDate,
  endDate,
}: {
  startDate: Date;
  endDate: Date;
}) {
  return `${date(startDate, "UTC")} – ${date(endDate, "UTC")}`;
}

function formatChosenDays(dateRange: ExplorationDateRange) {
  return formatDays(calculateProductAnalyticsDateRange(dateRange));
}

function isSameDateRange(a: ExplorationDateRange, b: ExplorationDateRange) {
  return isEqual(omitBy(a, isNil), omitBy(b, isNil));
}

function getStandInDateRange(
  dateRangeRule: ImportDateRangeRule,
  dateRange: ExplorationDateRange,
): ExplorationDateRange | null {
  switch (dateRangeRule.type) {
    case "experimentPhase":
      return null;
    case "userChosen":
      return isSameDateRange(dateRange, dateRangeRule.defaultDateRange)
        ? null
        : dateRangeRule.defaultDateRange;
  }
}

function useCachedPopulationSize(
  population: SizedImport["population"],
  unit: string,
  dateRange: ExplorationDateRange,
) {
  // useExploration reads the cache again whenever its config object changes.
  const [sizeQuery] = useState(() =>
    getPopulationSizeQuery(population, unit, dateRange),
  );
  const { data, checked, loading, error, refresh } = useExploration(
    sizeQuery.config,
  );
  return {
    estimate: sizeQuery.readSize(data),
    checkedCache: checked,
    calculating: loading,
    error,
    calculate: () => refresh("preferred"),
  };
}

export default function PopulationImportSizeEstimate(sized: SizedImport) {
  // useExploration keeps its last result after a cache miss.
  const sizeQueryKey = JSON.stringify([
    sized.population.id,
    sized.population.steps,
    sized.unit,
    sized.dateRange,
  ]);
  return (
    <Flex direction="column" gap="1">
      <Text weight="semibold">Estimated Population size</Text>
      <Box role="status">
        <SizeOfImport key={sizeQueryKey} {...sized} />
      </Box>
    </Flex>
  );
}

function SizeOfImport({
  population,
  unit,
  dateRangeRule,
  dateRange,
  memberLimit,
  disabled,
}: SizedImport) {
  const { estimate, checkedCache, calculating, error, calculate } =
    useCachedPopulationSize(population, unit, dateRange);

  if (calculating) {
    return (
      <Flex align="center" gap="2">
        <LoadingSpinner />
        <Text size="sm" color="text-low">
          Calculating size estimate
        </Text>
      </Flex>
    );
  }
  if (!checkedCache) return <CheckingForSize />;

  const standInDateRange = getStandInDateRange(dateRangeRule, dateRange);
  const chosenDays = formatChosenDays(dateRange);
  return (
    <Flex direction="column" gap="2">
      {estimate.type === "estimated" ? (
        <EstimatedSize
          estimate={estimate}
          chosenDays={chosenDays}
          memberLimit={memberLimit}
          dateRangeRule={dateRangeRule}
        />
      ) : standInDateRange ? (
        <SizeInStandInDateRange
          population={population}
          unit={unit}
          standInDateRange={standInDateRange}
          chosenDays={chosenDays}
          onCalculate={calculate}
          disabled={disabled}
        />
      ) : (
        <SizeNotCalculated onCalculate={calculate} disabled={disabled} />
      )}
      {error && <SizeEstimateError error={error} />}
    </Flex>
  );
}

function EstimatedSize({
  estimate,
  chosenDays,
  memberLimit,
  dateRangeRule,
}: {
  estimate: Extract<PopulationSizeEstimate, { type: "estimated" }>;
  chosenDays: string;
  memberLimit: number;
  dateRangeRule: ImportDateRangeRule;
}) {
  const computedForDays = formatDays(estimate.computedFor);
  const coversOtherDays = computedForDays !== chosenDays;
  return (
    <>
      <Flex direction="column" gap="1">
        <Text>
          About {formatMembers(estimate.members)}
          {coversOtherDays && ` from ${computedForDays}`}
        </Text>
        <Text size="sm" color="text-low">
          Calculated{" "}
          <Tooltip content={datetime(estimate.computedAt)}>
            <span tabIndex={0}>
              {formatDistanceStrict(estimate.computedAt, new Date(), {
                addSuffix: true,
              })}
            </span>
          </Tooltip>
          .
        </Text>
      </Flex>
      {estimate.members === 0 && (
        <Callout status="warning">{describeNoMembers(dateRangeRule)}</Callout>
      )}
      {estimate.members > memberLimit && (
        <Callout status="warning">
          {describeOverLimit(dateRangeRule, estimate.members, memberLimit)}
        </Callout>
      )}
    </>
  );
}

function describeOverLimit(
  dateRangeRule: ImportDateRangeRule,
  members: number,
  memberLimit: number,
): string {
  const overLimit = `includes about ${formatMembers(members)}, more than the ${formatCount(memberLimit)} an import allows, so the import is likely to fail.`;
  switch (dateRangeRule.type) {
    case "userChosen":
      return `The selected date range ${overLimit} Choose a shorter date range to import fewer members.`;
    case "experimentPhase":
      return `The experiment's phase ${overLimit} Select a different Population to import fewer members.`;
  }
}

function describeNoMembers(dateRangeRule: ImportDateRangeRule): string {
  switch (dateRangeRule.type) {
    case "userChosen":
      return "No members were found in the selected date range, so the import is likely to fail. Choose a different date range.";
    case "experimentPhase":
      return "No members were found in the experiment's phase, so the import is likely to fail. Select a different Population.";
  }
}

function CheckingForSize() {
  return (
    <Text size="sm" color="text-low">
      Checking for a size estimate...
    </Text>
  );
}

function SizeEstimateError({ error }: { error: string }) {
  return (
    <HelperText status="error">
      Could not get the size estimate: {asSentence(error)} You can still import.
    </HelperText>
  );
}

function SizeNotCalculated({
  onCalculate,
  disabled,
}: {
  onCalculate: () => void;
  disabled: boolean;
}) {
  return (
    <Text size="sm" color="text-low">
      Size not calculated.{" "}
      <Link onClick={onCalculate} disabled={disabled}>
        Calculate
      </Link>
    </Text>
  );
}

function SizeInStandInDateRange({
  population,
  unit,
  standInDateRange,
  chosenDays,
  onCalculate,
  disabled,
}: Pick<SizedImport, "population" | "unit" | "disabled"> & {
  standInDateRange: ExplorationDateRange;
  chosenDays: string;
  onCalculate: () => void;
}) {
  const { estimate, checkedCache, error } = useCachedPopulationSize(
    population,
    unit,
    standInDateRange,
  );
  if (!checkedCache) return <CheckingForSize />;

  if (estimate.type === "notCalculated") {
    return (
      <>
        <SizeNotCalculated onCalculate={onCalculate} disabled={disabled} />
        {error && <SizeEstimateError error={error} />}
      </>
    );
  }
  return (
    <Flex direction="column" gap="1">
      <Text>About {formatMembers(estimate.members)} in the last 30 days</Text>
      <Text size="sm" color="text-low">
        <Link onClick={onCalculate} disabled={disabled}>
          Calculate for {chosenDays}
        </Link>
      </Text>
    </Flex>
  );
}
