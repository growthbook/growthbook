import { useState } from "react";
import { isEqual } from "lodash";
import { Flex } from "@radix-ui/themes";
import { calculateProductAnalyticsDateRange } from "shared/enterprise";
import type { ImportDateRangeRule } from "shared/saved-group-warehouse-imports";
import type {
  ApiPopulation,
  ExplorationDateRange,
  PopulationStep,
} from "shared/validators";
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
  step: PopulationStep;
  unit: string;
  dateRangeRule: ImportDateRangeRule;
  dateRange: ExplorationDateRange;
  memberLimit: number;
};

function formatMembers(members: number) {
  return members.toLocaleString("en-US");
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

/** Reads its size from the cache only: a query runs when Calculate is selected. */
export default function PopulationImportSizeEstimate(sized: SizedImport) {
  // useExploration keeps its last result after a cache miss, so each size query gets its own mount.
  const sizeQueryKey = JSON.stringify([
    sized.population.id,
    sized.unit,
    sized.dateRange,
  ]);
  return <SizeOfImport key={sizeQueryKey} {...sized} />;
}

function SizeOfImport({
  population,
  step,
  unit,
  dateRangeRule,
  dateRange,
  memberLimit,
}: SizedImport) {
  const [sizeQuery] = useState(() =>
    getPopulationSizeQuery(population, step, unit, dateRange),
  );
  const { data, checked, loading, error, refresh } = useExploration(
    sizeQuery.config,
  );
  const calculate = () => refresh("preferred");

  if (loading) {
    return (
      <Flex align="center" gap="2">
        <LoadingSpinner />
        <Text size="sm" color="text-low">
          Calculating size estimate
        </Text>
      </Flex>
    );
  }
  if (!checked) return null;

  const estimate = sizeQuery.readSize(data);
  const uncachedChosenRangeHasDefault =
    dateRangeRule.type === "userChosen" &&
    !isEqual(dateRange, dateRangeRule.defaultDateRange);
  return (
    <Flex direction="column" gap="2">
      {estimate.type === "estimated" ? (
        <EstimatedSize estimate={estimate} memberLimit={memberLimit} />
      ) : uncachedChosenRangeHasDefault ? (
        <SizeInDefaultDateRange
          population={population}
          step={step}
          unit={unit}
          defaultDateRange={dateRangeRule.defaultDateRange}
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
}: {
  estimate: Extract<PopulationSizeEstimate, { type: "estimated" }>;
  memberLimit: number;
}) {
  return (
    <>
      <Text size="sm" color="text-low">
        About {formatMembers(estimate.members)} members. Calculated{" "}
        {formatDay(new Date(estimate.computedAt))}.
      </Text>
      {estimate.members > memberLimit && (
        <Callout status="warning">
          The selected date range includes about{" "}
          {formatMembers(estimate.members)} members, and an import is limited to{" "}
          {formatMembers(memberLimit)}. Choose a shorter date range to import
          fewer members.
        </Callout>
      )}
    </>
  );
}

function SizeNotCalculated({ onCalculate }: { onCalculate: () => void }) {
  return (
    <Text size="sm" color="text-low">
      Size not calculated. <Link onClick={onCalculate}>Calculate</Link>
    </Text>
  );
}

/** What to show while the chosen dates have no size: the default range's, when it is cached. */
function SizeInDefaultDateRange({
  population,
  step,
  unit,
  defaultDateRange,
  chosenDays,
  onCalculate,
}: Pick<SizedImport, "population" | "step" | "unit"> & {
  defaultDateRange: ExplorationDateRange;
  chosenDays: string;
  onCalculate: () => void;
}) {
  const [sizeQuery] = useState(() =>
    getPopulationSizeQuery(population, step, unit, defaultDateRange),
  );
  const { data, checked } = useExploration(sizeQuery.config);
  if (!checked) return null;

  const estimate = sizeQuery.readSize(data);
  if (estimate.type === "notCalculated") {
    return <SizeNotCalculated onCalculate={onCalculate} />;
  }
  return (
    <Text size="sm" color="text-low">
      About {formatMembers(estimate.members)} members in the last 30 days.{" "}
      <Link onClick={onCalculate}>Calculate for {chosenDays}</Link>
    </Text>
  );
}
