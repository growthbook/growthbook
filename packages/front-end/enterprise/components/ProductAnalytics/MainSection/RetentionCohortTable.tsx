import { useMemo } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { computeRetentionCurve, getRetainedCount } from "shared/enterprise";
import type {
  ExplorationConfig,
  ProductAnalyticsExploration,
} from "shared/validators";
import type { QueryInterface } from "shared/types/query";
import Heatmap, { type HeatmapRow } from "@/ui/Heatmap";
import Text from "@/ui/Text";
import DisplayTestQueryResults from "@/components/Settings/DisplayTestQueryResults";
import {
  formatCohortStart,
  formatRetentionRate,
  getRetentionCohorts,
  getRetentionSettings,
  retentionPeriodLabel,
  retentionPeriodName,
} from "./retentionDisplay";

function cellTitle(retained: number, size: number, complete: boolean): string {
  const counts = `${retained.toLocaleString()} of ${size.toLocaleString()}`;
  return complete ? counts : `${counts} so far. This period isn't over yet.`;
}

export default function RetentionCohortTable({
  exploration,
  submittedExploreState,
  error,
  loading,
  query,
}: {
  exploration: ProductAnalyticsExploration | null;
  submittedExploreState: ExplorationConfig | null;
  error: string | null;
  loading: boolean;
  query: QueryInterface | null;
}) {
  const settings = useMemo(
    () => getRetentionSettings(submittedExploreState),
    [submittedExploreState],
  );
  const cohorts = useMemo(
    () => getRetentionCohorts(exploration),
    [exploration],
  );

  const table = useMemo(() => {
    if (!settings || !cohorts.length) return null;
    const { period, retentionType } = settings;
    const periodCount = Math.max(...cohorts.map((c) => c.row.periods.length));
    // Period 0 is always the whole cohort, so the grid starts at period 1 and
    // the color scale spreads over the values that differ.
    const offsets = Array.from({ length: periodCount - 1 }, (_, i) => i + 1);
    const columns = offsets.map((offset) => ({
      key: String(offset),
      header: retentionPeriodLabel(period, offset),
    }));

    const curve = computeRetentionCurve(
      cohorts.map((c) => c.row),
      retentionType,
    );
    const totalUsers = cohorts.reduce((sum, c) => sum + c.row.cohortSize, 0);
    const summaryRow: HeatmapRow = {
      key: "all",
      label: <Text weight="medium">All cohorts</Text>,
      leading: [totalUsers.toLocaleString()],
      cells: offsets.map((offset) => {
        const point = curve[offset];
        if (!point || point.rate === null) return { value: null };
        return {
          value: point.rate,
          display: `${formatRetentionRate(point.rate)}${point.complete ? "" : "*"}`,
          title: cellTitle(point.retained, point.cohortSize, point.complete),
        };
      }),
    };

    const cohortRows: HeatmapRow[] = cohorts.map(({ start, row }) => ({
      key: start ?? "",
      label: formatCohortStart(start),
      leading: [row.cohortSize.toLocaleString()],
      cells: offsets.map((offset) => {
        const cell = row.periods[offset];
        const retained = cell ? getRetainedCount(cell, retentionType) : null;
        if (!cell || retained === null || row.cohortSize === 0) {
          return { value: null, display: "" };
        }
        const rate = retained / row.cohortSize;
        return {
          value: rate,
          display: `${formatRetentionRate(rate)}${cell.complete ? "" : "*"}`,
          title: cellTitle(retained, row.cohortSize, cell.complete),
        };
      }),
    }));

    const hasPartial = cohorts.some((c) =>
      c.row.periods.some((p, i) => i > 0 && !p.complete && p.retained !== null),
    );
    return {
      columns,
      rows: [summaryRow, ...cohortRows],
      hasPartial,
      period,
      unit: settings.unit,
    };
  }, [settings, cohorts]);

  // Errors and empty results show the query, like the other explorers.
  if ((error || !table) && !loading) {
    return (
      <DisplayTestQueryResults
        results={[]}
        duration={query?.statistics?.executionDurationMs ?? 0}
        sql={query?.query || ""}
        error={error || ""}
        showSampleHeader={false}
        showDuration={!!query?.statistics}
      />
    );
  }
  if (!table) {
    return (
      <Flex p="4" align="center" justify="center" style={{ flex: 1 }}>
        <Text color="text-mid" weight="medium">
          Loading...
        </Text>
      </Flex>
    );
  }
  if (table.columns.length === 0) {
    return (
      <Flex p="4" align="center" justify="center" style={{ flex: 1 }}>
        <Text color="text-mid" weight="medium">
          Show at least one period to see retention.
        </Text>
      </Flex>
    );
  }

  return (
    <Box style={{ height: "100%", overflow: "auto" }}>
      <Heatmap
        columns={table.columns}
        rows={table.rows}
        labelHeader={`${retentionPeriodName(table.period)} starting`}
        leadingColumns={[
          { key: "users", header: table.unit ?? "Cohort size", align: "end" },
        ]}
        labelColumnWidth="160px"
        normalize="all"
        colorScale="indigo"
        formatValue={formatRetentionRate}
        emptyDisplay=""
        stickyHeader
      />
      {table.hasPartial && (
        <Box mt="2">
          <Text size="sm" color="text-low">
            * This period isn&apos;t over yet, so the value can still go up.
          </Text>
        </Box>
      )}
    </Box>
  );
}
