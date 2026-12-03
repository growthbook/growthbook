import { Flex } from "@radix-ui/themes";
import { useEffect, useState, type ReactNode } from "react";
import {
  resolveComparisonMode,
  resolveComparisonPreviousTimeFrame,
} from "shared/enterprise";
import { useExplorerContext } from "@/enterprise/components/ProductAnalytics/ExplorerContext";
import { isTimelessSqlExploration } from "@/enterprise/components/ProductAnalytics/util";
import DateRangeCompareDropdown from "@/enterprise/components/ProductAnalytics/DateRangeCompareDropdown";
import type { DateRangeCompareValue } from "@/enterprise/components/ProductAnalytics/DateRangeComparePanel";
import { useOptionalSqlEditorContext } from "@/enterprise/components/ProductAnalytics/SqlEditorContext";
import Tooltip from "@/components/Tooltip/Tooltip";
import GraphTypeSelector from "./GraphTypeSelector";
import FunnelGraphTypeSelector from "./FunnelGraphTypeSelector";
import FunnelYAxisSelector from "./FunnelYAxisSelector";
import JourneyGraphTypeSelector from "./JourneyGraphTypeSelector";

// Every toolbar item sits in a row this tall so they line up under align="start".
const ROW_HEIGHT = "32px";

export default function Toolbar({ status }: { status?: ReactNode }) {
  const {
    draftExploreState,
    setDraftExploreState,
    compareEnabled,
    comparisonMode,
    managedWarehouseUnavailable,
  } = useExplorerContext();
  const isFunnel = draftExploreState.dataset?.type === "funnel";
  const isJourney = draftExploreState.dataset?.type === "journey";
  const isRawTable =
    draftExploreState.dataset?.type === "sql" &&
    draftExploreState.chartType === "rawTable";
  const viewMode = useOptionalSqlEditorContext()?.viewMode ?? "explore";
  const dateControlsDisabled = isTimelessSqlExploration(draftExploreState);
  const [dateTooltipArmed, setDateTooltipArmed] = useState(false);

  // Explore stays mounted as `display: none` on the Build tab. Showing it
  // fires a synthetic mouseenter if the cursor is already over the date
  // control, and a leftover Tooltip `open` would portal into the top-right.
  // Ignore hover until the pointer actually moves after the tab switch.
  useEffect(() => {
    if (viewMode === "dataset") {
      setDateTooltipArmed(false);
      return;
    }
    setDateTooltipArmed(false);
    const switchedAt = Date.now();
    const arm = () => {
      // The click that selected Explore Dataset itself generates pointermove.
      if (Date.now() - switchedAt < 150) return;
      setDateTooltipArmed(true);
      window.removeEventListener("pointermove", arm);
    };
    window.addEventListener("pointermove", arm);
    return () => window.removeEventListener("pointermove", arm);
  }, [viewMode]);
  // Bucketing only applies to a date dimension, so a chart without one has no
  // granularity to show.
  const showGranularity =
    !isFunnel &&
    !isJourney &&
    ["line", "area", "timeseries-table"].includes(draftExploreState.chartType);

  const dateRangeValue: DateRangeCompareValue = {
    dateRange: draftExploreState.dateRange,
    comparison: compareEnabled
      ? {
          enabled: true,
          mode: comparisonMode,
          previousTimeFrame: draftExploreState.previousTimeFrame,
        }
      : null,
    granularity:
      draftExploreState.dimensions.find((d) => d.dimensionType === "date")
        ?.dateGranularity ?? "auto",
  };

  const applyDateRange = ({
    dateRange,
    comparison,
    granularity,
  }: DateRangeCompareValue) => {
    setDraftExploreState((prev) => {
      const next = {
        ...prev,
        dateRange,
        ...(granularity
          ? {
              dimensions: prev.dimensions.map((d) =>
                d.dimensionType === "date"
                  ? { ...d, dateGranularity: granularity }
                  : d,
              ),
            }
          : {}),
      };
      if (!comparison?.enabled) {
        const {
          previousTimeFrame: _,
          comparisonMode: __,
          ...withoutCompare
        } = next;
        return withoutCompare;
      }
      const mode = resolveComparisonMode(comparison);
      return {
        ...next,
        comparisonMode: mode,
        previousTimeFrame: resolveComparisonPreviousTimeFrame(
          dateRange,
          comparison,
        ),
      };
    });
  };

  const dateRangeDropdown = (
    <DateRangeCompareDropdown
      showCompare={!isJourney && !isRawTable}
      showGranularity={showGranularity}
      value={dateRangeValue}
      onChange={applyDateRange}
      disabled={dateControlsDisabled || managedWarehouseUnavailable}
    />
  );

  return (
    // Wraps only when the toolbar can't fit the status's buttons; labels
    // truncate first.
    <Flex align="start" wrap="wrap" gap="3" width="100%" minHeight={ROW_HEIGHT}>
      {/* Left Side */}
      <Flex align="center" gap="3" flexShrink="0" height={ROW_HEIGHT}>
        {isFunnel ? (
          <FunnelGraphTypeSelector />
        ) : isJourney ? (
          <JourneyGraphTypeSelector />
        ) : (
          <GraphTypeSelector />
        )}
        {isFunnel && draftExploreState.chartType !== "table" && (
          <FunnelYAxisSelector />
        )}
      </Flex>

      {/* A zero basis lets the status label truncate instead of wrapping the
          row; its minimum width is still its spinner or Refresh button. */}
      {status ? (
        <Flex
          align="center"
          justify="end"
          flexGrow="1"
          flexBasis="0"
          height={ROW_HEIGHT}
        >
          {status}
        </Flex>
      ) : null}

      {/* Right Side — everything wraps and stays right-aligned as one row. */}
      <Flex
        align="center"
        justify="end"
        wrap="wrap"
        gap="3"
        minWidth="0"
        ml="auto"
      >
        {dateControlsDisabled && viewMode !== "dataset" ? (
          <Tooltip
            body={
              isRawTable
                ? "Update your SQL query to return a date or timestamp column to filter by date."
                : "Update your SQL query to return a date or timestamp column to compare date ranges."
            }
            shouldDisplay={dateTooltipArmed}
            ignoreMouseEvents={!dateTooltipArmed}
            usePortal
            style={{ display: "inline-flex" }}
          >
            {dateRangeDropdown}
          </Tooltip>
        ) : (
          dateRangeDropdown
        )}
      </Flex>
    </Flex>
  );
}
