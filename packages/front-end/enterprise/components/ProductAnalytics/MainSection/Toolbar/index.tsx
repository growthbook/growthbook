import { Flex } from "@radix-ui/themes";
import { useEffect, useState } from "react";
import { isEqual } from "lodash";
import {
  resolveComparisonMode,
  resolveComparisonPreviousTimeFrame,
} from "shared/enterprise";
import { useExplorerContext } from "@/enterprise/components/ProductAnalytics/ExplorerContext";
import {
  ExplorerDraftConfig,
  isTimelessSqlExploration,
} from "@/enterprise/components/ProductAnalytics/util";
import DateRangeCompareDropdown from "@/enterprise/components/ProductAnalytics/DateRangeCompareDropdown";
import type { DateRangeCompareValue } from "@/enterprise/components/ProductAnalytics/DateRangeComparePanel";
import { useOptionalSqlEditorContext } from "@/enterprise/components/ProductAnalytics/SqlEditorContext";
import Tooltip from "@/components/Tooltip/Tooltip";
import GraphTypeSelector from "./GraphTypeSelector";
import FunnelGraphTypeSelector from "./FunnelGraphTypeSelector";
import FunnelYAxisSelector from "./FunnelYAxisSelector";
import JourneyGraphTypeSelector from "./JourneyGraphTypeSelector";

export default function Toolbar() {
  const {
    draftExploreState,
    setDraftExploreState,
    handleSubmit,
    isStale,
    isSubmittable,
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

  /**
   * Applies the panel and runs the query. Left to the auto-submit, a new date
   * range on a customer warehouse only checks the cache, so the chart would sit
   * stale until Update; Apply is an explicit request for that window.
   */
  const applyDateRange = ({
    dateRange,
    comparison,
    granularity,
  }: DateRangeCompareValue) => {
    const withRange: ExplorerDraftConfig = {
      ...draftExploreState,
      dateRange,
      ...(granularity
        ? {
            dimensions: draftExploreState.dimensions.map((d) =>
              d.dimensionType === "date"
                ? { ...d, dateGranularity: granularity }
                : d,
            ),
          }
        : {}),
    };
    let next: ExplorerDraftConfig;
    if (!comparison?.enabled) {
      const {
        previousTimeFrame: _,
        comparisonMode: __,
        ...withoutCompare
      } = withRange;
      next = withoutCompare;
    } else {
      next = {
        ...withRange,
        comparisonMode: resolveComparisonMode(comparison),
        previousTimeFrame: resolveComparisonPreviousTimeFrame(
          dateRange,
          comparison,
        ),
      };
    }

    // Same gate as Update: a required inline filter left empty would be
    // stripped on submit, running the query unfiltered. Stage the range and
    // let the auto-submit pick it up once the config is complete.
    if (!isSubmittable) {
      setDraftExploreState(next);
      return;
    }
    if (isEqual(next, draftExploreState)) {
      // `setDraft` skips the next auto-submit, which an unchanged draft never
      // triggers, so it would swallow a later one. Nothing changed: only rerun
      // a chart that is already waiting on an Update.
      if (isStale) void handleSubmit();
      return;
    }
    void handleSubmit({ setDraft: true, config: next });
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
    <Flex align="start" gap="3" width="100%" style={{ minHeight: "32px" }}>
      {/* Left Side */}
      <Flex align="center" gap="3" style={{ flexShrink: 0, height: "32px" }}>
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

      {/* Right Side — everything wraps and stays right-aligned as one row. */}
      <Flex
        align="center"
        justify="end"
        wrap="wrap"
        gap="3"
        style={{ flexGrow: 1, minWidth: 0 }}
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
