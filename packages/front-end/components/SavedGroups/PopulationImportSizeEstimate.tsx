import { useState } from "react";
import { isEqual, isNil, omitBy } from "lodash";
import { Flex } from "@radix-ui/themes";
import { calculateProductAnalyticsDateRange } from "shared/enterprise";
import type { ImportDateRangeRule } from "shared/saved-group-warehouse-imports";
import type { ApiPopulation, ExplorationDateRange } from "shared/validators";
import {
  getPopulationSizeQuery,
  type PopulationSizeEstimate,
} from "@/components/Populations/populationSizeEstimate";
import useExploration from "@/enterprise/components/ProductAnalytics/useExploration";
import LoadingSpinner from "@/components/LoadingSpinner";
import Callout from "@/ui/Callout";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import Text from "@/ui/Text";

type SizedImport = {
  population: Pick<ApiPopulation, "id" | "datasource" | "steps">;
  unit: string;
  dateRangeRule: ImportDateRangeRule;
  dateRange: ExplorationDateRange;
  memberLimit: number;
};

function formatCount(count: number) {
  return count.toLocaleString("en-US");
}

function formatMembers(members: number) {
  return `${formatCount(members)} ${members === 1 ? "member" : "members"}`;
}

function formatDay(date: Date, timeZone?: "UTC") {
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone,
  });
}

function formatDays(dateRange: ExplorationDateRange) {
  const { startDate, endDate } = calculateProductAnalyticsDateRange(dateRange);
  return `${formatDay(startDate, "UTC")} to ${formatDay(endDate, "UTC")}`;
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
  return <SizeOfImport key={sizeQueryKey} {...sized} />;
}

function SizeOfImport({
  population,
  unit,
  dateRangeRule,
  dateRange,
  memberLimit,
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
  if (!checkedCache) return null;

  const standInDateRange = getStandInDateRange(dateRangeRule, dateRange);
  return (
    <Flex direction="column" gap="2">
      {estimate.type === "estimated" ? (
        <EstimatedSize
          estimate={estimate}
          memberLimit={memberLimit}
          dateRangeRule={dateRangeRule}
        />
      ) : standInDateRange ? (
        <SizeInStandInDateRange
          population={population}
          unit={unit}
          standInDateRange={standInDateRange}
          chosenDays={formatDays(dateRange)}
          onCalculate={calculate}
        />
      ) : (
        <SizeNotCalculated onCalculate={calculate} />
      )}
      {error && <HelperText status="error">{error}</HelperText>}
    </Flex>
  );
}

function EstimatedSize({
  estimate,
  memberLimit,
  dateRangeRule,
}: {
  estimate: Extract<PopulationSizeEstimate, { type: "estimated" }>;
  memberLimit: number;
  dateRangeRule: ImportDateRangeRule;
}) {
  return (
    <>
      <Text size="sm" color="text-low">
        About {formatMembers(estimate.members)}. Calculated{" "}
        {formatDay(estimate.computedAt)}.
      </Text>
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
      return `The experiment's phase ${overLimit}`;
  }
}

function SizeNotCalculated({ onCalculate }: { onCalculate: () => void }) {
  return (
    <Text size="sm" color="text-low">
      Size not calculated. <Link onClick={onCalculate}>Calculate</Link>
    </Text>
  );
}

function SizeInStandInDateRange({
  population,
  unit,
  standInDateRange,
  chosenDays,
  onCalculate,
}: Pick<SizedImport, "population" | "unit"> & {
  standInDateRange: ExplorationDateRange;
  chosenDays: string;
  onCalculate: () => void;
}) {
  const { estimate, checkedCache, error } = useCachedPopulationSize(
    population,
    unit,
    standInDateRange,
  );
  if (!checkedCache) return null;

  if (estimate.type === "notCalculated") {
    return (
      <>
        <SizeNotCalculated onCalculate={onCalculate} />
        {error && <HelperText status="error">{error}</HelperText>}
      </>
    );
  }
  return (
    <Text size="sm" color="text-low">
      About {formatMembers(estimate.members)} in the last 30 days.{" "}
      <Link onClick={onCalculate}>Calculate for {chosenDays}</Link>
    </Text>
  );
}
