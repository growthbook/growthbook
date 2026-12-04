import { useMemo } from "react";
import type {
  ComparisonMode,
  ExplorationConfig,
  JourneyPathStep,
  ProductAnalyticsExploration,
  ProductAnalyticsResultRow,
} from "shared/validators";
import { datasetHasValues } from "shared/validators";
import {
  calculateProductAnalyticsDateRange,
  getComparisonAlignmentStrategy,
  getDateGranularity,
  buildAlignedComparisonRowLookup,
  getCurrentBucketXValues,
  getValueName,
  isComparedMetricColumn,
} from "shared/enterprise";
import type { ComparisonAlignmentStrategy } from "shared/enterprise";
import { FactTableDefinition } from "shared/types/fact-table";
import { parseWarehouseDate } from "shared/dates";
import {
  compareJourneyStepValues,
  journeyDisplayLookaheadDepth,
  journeyResultToStepValues,
} from "shared/journeys";
import type { HeaderStructure } from "@/components/Settings/DisplayTestQueryResults";
import {
  sortExplorationRows,
  getExplorationRenderOpts,
  buildExplorationColumns,
  getExplorationCellValue,
  formatDateByGranularity,
  formatDurationMs,
  getFunnelStepDisplayLabel,
  buildExplorationTableColumnFormats,
  type ExplorationTableColumnFormat,
  type ResolvedGranularity,
  type ExplorationColumn,
  type RenderOpts,
} from "@/enterprise/components/ProductAnalytics/util";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useCurrency } from "@/hooks/useCurrency";
import {
  getExplorationColumnFormat,
  getExplorerValueFormats,
} from "@/enterprise/components/ProductAnalytics/valueFormat";

// In compare mode only metric columns split into current and previous (a
// ratio's Numerator / Denominator are hidden)
function showsCurrentPeriodOnly(col: ExplorationColumn): boolean {
  return col.kind !== "metric";
}

// The metric's own name, for headers that group or replace a ratio's parts
function metricColumnName(
  config: ExplorationConfig | null | undefined,
  col: { metricIndex: number; label: string },
): string {
  const ds = config?.dataset;
  const value = datasetHasValues(ds) ? ds.values[col.metricIndex] : undefined;
  return value ? getValueName(value, col.metricIndex) : col.label;
}

// Compare mode hides a ratio's numerator and denominator, so its value column is just the metric
function comparedColumnLabel(
  config: ExplorationConfig | null | undefined,
  col: Extract<ExplorationColumn, { kind: "metric" }>,
): string {
  return col.sub === "value" ? metricColumnName(config, col) : col.label;
}

/**
 * Turn a raw cell value (from the shared column schema) into the row value
 * the table shows and the CSV exports: date buckets become labels, metrics
 * stay unrounded numbers. Rounding and number display formatting are not
 * done here; see `formatExplorationTableCell`.
 */
function formatCellForTable(
  raw: string | number | null,
  col: ExplorationColumn,
  context: {
    resolvedGranularity: ResolvedGranularity | null;
    submittedExploreState: {
      dimensions?: { dimensionType?: string }[];
    } | null;
    hasNoDimensions: boolean;
  },
): unknown {
  if (col.kind === "dimension") {
    if (raw == null || raw === "") {
      return context.hasNoDimensions ? "Total" : "";
    }
    const d = context.submittedExploreState?.dimensions?.[col.dimIndex];
    if (
      d?.dimensionType === "date" &&
      typeof raw === "string" &&
      context.resolvedGranularity
    ) {
      return formatDateByGranularity(
        parseWarehouseDate(raw),
        context.resolvedGranularity,
      );
    }
    return raw;
  }
  if (raw == null) return "";
  return raw;
}

/**
 * Metadata for each ordered table column when date-range comparison is active.
 * Row keys still use `__prev` / `__curr` / `__trend` suffixes for stable CSV export;
 * this object describes their role so callers need not parse key strings.
 */
export type ExplorationTableCompareColumnMeta =
  | { compareCell: "previous" }
  | {
      compareCell: "current";
      /** Row key for the synthetic `%` change paired with this column. */
      trendRowKey: string;
    };

/**
 * Column key for the dedicated "previous date" column rendered right after the
 * current-period date column in compare mode (timeseries only). Holds the
 * aligned previous-period bucket date so it reads as a parallel date column
 * rather than being tucked inside each previous metric cell.
 */
const PREV_BUCKET_DATE_KEY = "__prevBucketDate";

export interface ExplorationTableData {
  rowData: Record<string, unknown>[];
  /** Stable machine keys used to index into each row object. */
  orderedColumnKeys: string[];
  /** Display labels, 1:1 aligned with orderedColumnKeys. */
  columnLabels: string[];
  headerStructure: HeaderStructure | null;
  explorationReturnedNoData: boolean;
  csvColumnKeys?: string[];
  csvColumnLabels?: string[];
  /** When true, rows include `__prev` / `__curr` / `__trend` keys per metric column. */
  tableCompareActive: boolean;
  /**
   * When `tableCompareActive`, maps ordered column keys for compared metrics to
   * `previous` / `current` (and trend key for current). Dimension keys are omitted.
   */
  compareColumnMetaByKey?: Record<string, ExplorationTableCompareColumnMeta>;
  /**
   * How each column's cells are displayed, keyed by column key. Labels
   * (dimension values, formatted dates) are text; quantities are numbers.
   */
  columnFormats: Record<string, ExplorationTableColumnFormat>;
}

/** Per-step subcolumn metadata for funnel result tables. */
const FUNNEL_STEP_SUBCOLS = [
  { key: "count", label: "Count" },
  { key: "fromPrev", label: "From prev" },
  { key: "fromStart", label: "From start" },
  { key: "avgTime", label: "Avg time" },
] as const;

function formatPct(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(1)}%`;
}

/**
 * Funnel result schema. Plan: wide format — one row per dimension value,
 * one column-group per step. When no dimension is set, fall back to a long
 * format (one row per step) for readability.
 */
function computeCountTrend(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return ((current - previous) / previous) * 100;
}

function buildFunnelTableData(
  exploration: ProductAnalyticsExploration | null,
  submittedExploreState: ExplorationConfig,
  getFactTableById: (id: string) => FactTableDefinition | null,
  comparisonExploration?: ProductAnalyticsExploration | null,
  comparisonAlignment?: ComparisonAlignmentStrategy,
): ExplorationTableData {
  if (submittedExploreState.dataset.type !== "funnel") {
    return {
      rowData: [],
      orderedColumnKeys: [],
      columnLabels: [],
      headerStructure: null,
      explorationReturnedNoData: true,
      tableCompareActive: false,
      columnFormats: {},
    };
  }
  const steps = submittedExploreState.dataset.steps;
  const rows = exploration?.result?.rows ?? [];
  const cmpRows = comparisonExploration?.result?.rows ?? [];
  const compareActive = cmpRows.length > 0;
  const hasDimension = (submittedExploreState.dimensions?.length ?? 0) > 0;
  // Substitute filter previews for the default `Step N` names so table
  // column headers communicate which step is which. Passing `allSteps`
  // strips column+operator prefixes that are universal across every step
  // (e.g. `event_name=` when all steps filter on event_name).
  const stepLabels = steps.map((s, i) =>
    getFunnelStepDisplayLabel({
      step: s,
      factTable: s.factTableId ? getFactTableById(s.factTableId) : null,
      fallbackIndex: i,
      allSteps: steps,
    }),
  );

  if (!hasDimension) {
    // Long format: row per step, one row in the result.
    const orderedColumnKeys = compareActive
      ? [
          "step",
          "count__curr",
          "count__prev",
          "fromPrev",
          "fromStart",
          "avgTime",
        ]
      : ["step", "count", "fromPrev", "fromStart", "avgTime"];
    const columnLabels = compareActive
      ? [
          "Step",
          "Count — Current",
          "Count — Previous",
          "Conv. from previous",
          "Conv. from start",
          "Avg. time from previous",
        ]
      : [
          "Step",
          "Count",
          "Conv. from previous",
          "Conv. from start",
          "Avg. time from previous",
        ];

    const compareColumnMetaByKey: Record<
      string,
      ExplorationTableCompareColumnMeta
    > = compareActive
      ? {
          count__prev: { compareCell: "previous" },
          count__curr: { compareCell: "current", trendRowKey: "count__trend" },
        }
      : {};

    const firstRow = rows[0];
    const stepResults = firstRow?.steps ?? [];
    const firstStepCount = stepResults[0]?.count ?? 0;
    const cmpStepResults = cmpRows[0]?.steps ?? [];

    const rowData = steps.map((step, i) => {
      const result = stepResults[i];
      const count = result?.count ?? 0;
      const prevStepCount = i > 0 ? stepResults[i - 1]?.count : null;
      const fromPrev =
        prevStepCount != null && prevStepCount > 0
          ? count / prevStepCount
          : null;
      const fromStart = firstStepCount > 0 ? count / firstStepCount : null;
      const avgMs =
        result && result.timeFromPrevSumHrs != null && result.count
          ? (result.timeFromPrevSumHrs / result.count) * 3_600_000
          : null;

      const out: Record<string, unknown> = {
        step: stepLabels[i] ?? step.name,
        fromPrev: i === 0 ? "—" : formatPct(fromPrev),
        fromStart: formatPct(fromStart),
        avgTime: i === 0 ? "—" : formatDurationMs(avgMs),
      };
      if (compareActive) {
        const cmpCount = cmpStepResults[i]?.count ?? 0;
        out["count__curr"] = count;
        out["count__prev"] = cmpCount;
        out["count__trend"] = computeCountTrend(count, cmpCount);
      } else {
        out["count"] = count;
      }
      return out;
    });
    return {
      rowData,
      orderedColumnKeys,
      columnLabels,
      headerStructure: null,
      explorationReturnedNoData: !firstRow || stepResults.length === 0,
      tableCompareActive: compareActive,
      columnFormats: buildExplorationTableColumnFormats(
        rowData,
        ["step", "fromPrev", "fromStart", "avgTime"],
        [compareActive ? ["count__curr", "count__prev"] : ["count"]],
      ),
      ...(compareActive ? { compareColumnMetaByKey } : {}),
    };
  }

  // Wide format: row per dimension, one column-group per step.
  const dimensionLabel = (() => {
    const d = submittedExploreState.dimensions?.[0];
    if (!d) return "Dimension";
    if (d.dimensionType === "date") return "Date";
    if (d.dimensionType === "dynamic") return d.column ?? "Dimension";
    if (d.dimensionType === "static") return d.column;
    if (d.dimensionType === "slice") return "Slice";
    return "Dimension";
  })();

  const orderedColumnKeys: string[] = ["__dim_0__"];
  const columnLabels: string[] = [dimensionLabel];
  const row1: HeaderStructure["row1"] = [{ label: dimensionLabel, rowSpan: 2 }];
  const row2Labels: string[] = [];
  const textKeys: string[] = ["__dim_0__"];
  const numberKeyGroups: string[][] = [];
  const compareColumnMetaByKey: Record<
    string,
    ExplorationTableCompareColumnMeta
  > = {};

  steps.forEach((step, stepIdx) => {
    const label = stepLabels[stepIdx] ?? step.name;
    const subColCount = compareActive
      ? FUNNEL_STEP_SUBCOLS.length + 1
      : FUNNEL_STEP_SUBCOLS.length;
    row1.push({ label, colSpan: subColCount });
    FUNNEL_STEP_SUBCOLS.forEach((sub) => {
      if (sub.key === "count" && compareActive) {
        const currKey = `__step_${stepIdx}_count_curr__`;
        const prevKey = `__step_${stepIdx}_count_prev__`;
        const trendKey = `__step_${stepIdx}_count_trend__`;
        orderedColumnKeys.push(currKey, prevKey);
        numberKeyGroups.push([currKey, prevKey]);
        columnLabels.push(
          `${label} Count — Current`,
          `${label} Count — Previous`,
        );
        row2Labels.push("Count (curr)", "Count (prev)");
        compareColumnMetaByKey[prevKey] = { compareCell: "previous" };
        compareColumnMetaByKey[currKey] = {
          compareCell: "current",
          trendRowKey: trendKey,
        };
      } else {
        const key = `__step_${stepIdx}_${sub.key}__`;
        orderedColumnKeys.push(key);
        if (sub.key === "count") numberKeyGroups.push([key]);
        else textKeys.push(key);
        columnLabels.push(`${label} ${sub.label}`);
        row2Labels.push(sub.label);
      }
    });
  });
  const headerStructure: HeaderStructure = { row1, row2Labels };

  const sortedRows = [...rows].sort(
    (a, b) => (b.steps?.[0]?.count ?? 0) - (a.steps?.[0]?.count ?? 0),
  );

  const firstDimensionIsDate =
    submittedExploreState.dimensions?.[0]?.dimensionType === "date";
  const getAlignedCmpRow = compareActive
    ? buildAlignedComparisonRowLookup(
        sortedRows,
        cmpRows,
        firstDimensionIsDate,
        comparisonAlignment ?? "calendarYearOverYear",
        sortedRows.map((r) => String(r.dimensions[0] ?? "")),
      )
    : null;

  const rowData: Record<string, unknown>[] = [];
  for (const row of sortedRows) {
    const out: Record<string, unknown> = {};
    out["__dim_0__"] = row.dimensions[0] ?? "";
    const stepResults = row.steps ?? [];
    const firstStepCount = stepResults[0]?.count ?? 0;
    const cmpRow = getAlignedCmpRow?.(row.dimensions) ?? null;
    const cmpStepResults = cmpRow?.steps ?? [];

    steps.forEach((_step, stepIdx) => {
      const result = stepResults[stepIdx];
      const count = result?.count ?? 0;
      const prevStepCount =
        stepIdx > 0 ? stepResults[stepIdx - 1]?.count : null;
      const fromPrev =
        prevStepCount != null && prevStepCount > 0
          ? count / prevStepCount
          : null;
      const fromStart = firstStepCount > 0 ? count / firstStepCount : null;
      const avgMs =
        result && result.timeFromPrevSumHrs != null && result.count
          ? (result.timeFromPrevSumHrs / result.count) * 3_600_000
          : null;

      if (compareActive) {
        const cmpCount = cmpStepResults[stepIdx]?.count ?? 0;
        out[`__step_${stepIdx}_count_curr__`] = count;
        out[`__step_${stepIdx}_count_prev__`] = cmpCount;
        out[`__step_${stepIdx}_count_trend__`] = computeCountTrend(
          count,
          cmpCount,
        );
      } else {
        out[`__step_${stepIdx}_count__`] = count;
      }
      out[`__step_${stepIdx}_fromPrev__`] =
        stepIdx === 0 ? "—" : formatPct(fromPrev);
      out[`__step_${stepIdx}_fromStart__`] = formatPct(fromStart);
      out[`__step_${stepIdx}_avgTime__`] =
        stepIdx === 0 ? "—" : formatDurationMs(avgMs);
    });
    rowData.push(out);
  }

  return {
    rowData,
    orderedColumnKeys,
    columnLabels,
    headerStructure,
    explorationReturnedNoData: rowData.length === 0,
    tableCompareActive: compareActive,
    columnFormats: buildExplorationTableColumnFormats(
      rowData,
      textKeys,
      numberKeyGroups,
    ),
    ...(compareActive ? { compareColumnMetaByKey } : {}),
  };
}

function tableRowSteps(
  row: Record<string, unknown>,
  stepCount: number,
): (string | null)[] {
  const steps: (string | null)[] = [];
  for (let i = 0; i < stepCount; i++) {
    const v = row[`step_${i + 1}`];
    steps.push(typeof v === "string" ? v : null);
  }
  return steps;
}

function journeyResultRowToSqlTableRow(
  row: ProductAnalyticsResultRow,
  path: JourneyPathStep[],
  lookaheadDepth: number,
  hasDimension: boolean,
): Record<string, unknown> {
  const journey = row.journey;
  const steps = journey
    ? journeyResultToStepValues(journey, path, lookaheadDepth)
    : [];
  const out: Record<string, unknown> = {
    journeys: journey?.count ?? 0,
  };
  for (let i = 0; i < path.length + lookaheadDepth; i++) {
    out[`step_${i + 1}`] = steps[i] ?? null;
  }
  if (hasDimension) {
    out["dim_1"] = row.dimensions[0] ?? "";
  }
  return out;
}

export function buildJourneyTableData(
  exploration: ProductAnalyticsExploration | null,
  submittedExploreState: ExplorationConfig,
): ExplorationTableData {
  if (submittedExploreState.dataset.type !== "journey") {
    return {
      rowData: [],
      orderedColumnKeys: [],
      columnLabels: [],
      headerStructure: null,
      explorationReturnedNoData: true,
      tableCompareActive: false,
      columnFormats: {},
    };
  }
  const source =
    exploration?.config.dataset.type === "journey"
      ? exploration.config
      : submittedExploreState;
  const path = source.dataset.type === "journey" ? source.dataset.path : [];
  const hasDimension = source.dimensions.length > 0;
  const rows = exploration?.result?.rows ?? [];
  const lookaheadDepth = journeyDisplayLookaheadDepth(rows);
  const stepCount = path.length + lookaheadDepth;

  const orderedColumnKeys = [
    ...Array.from({ length: stepCount }, (_, i) => `step_${i + 1}`),
    ...(hasDimension ? ["dim_1"] : []),
    "journeys",
  ];
  const columnLabels = [...orderedColumnKeys];

  const rowData = rows
    .map((row) =>
      journeyResultRowToSqlTableRow(row, path, lookaheadDepth, hasDimension),
    )
    .sort((a, b) => {
      const byPath = compareJourneyStepValues(
        tableRowSteps(a, stepCount),
        tableRowSteps(b, stepCount),
      );
      if (byPath !== 0) return byPath;
      if (hasDimension) {
        const dimCmp = String(a["dim_1"] ?? "").localeCompare(
          String(b["dim_1"] ?? ""),
        );
        if (dimCmp !== 0) return dimCmp;
      }
      return Number(b.journeys) - Number(a.journeys);
    });

  return {
    rowData,
    orderedColumnKeys,
    columnLabels,
    headerStructure: null,
    explorationReturnedNoData: rows.length === 0,
    tableCompareActive: false,
    columnFormats: buildExplorationTableColumnFormats(
      rowData,
      orderedColumnKeys.filter((key) => key !== "journeys"),
      [["journeys"]],
    ),
  };
}

export default function useExplorationTableData(
  exploration: ProductAnalyticsExploration | null,
  submittedExploreState: ExplorationConfig | null,
  options?: {
    compareEnabled?: boolean;
    comparisonExploration?: ProductAnalyticsExploration | null;
    comparisonMode?: ComparisonMode | null;
    /** When set, `%` trend cells come from the server (aligned to sorted primary rows). */
    serverTableTrendsByRow?: Record<string, number | null>[] | null;
  },
): ExplorationTableData {
  const { getFactMetricById, getFactTableById } = useDefinitions();
  const displayCurrency = useCurrency();
  const compareEnabled = options?.compareEnabled ?? false;
  const comparisonExploration = options?.comparisonExploration ?? null;
  const serverTableTrendsByRow = options?.serverTableTrendsByRow ?? null;
  const comparisonAlignment = getComparisonAlignmentStrategy(
    options?.comparisonMode ?? "previousPeriod",
  );

  // Funnels have a wholly different column shape. Compute it once at the top
  // and bypass the rest of this hook (the metric/fact-table/data-source
  // shared schema below doesn't know about `row.steps`).
  const funnelTableData = useMemo(() => {
    if (submittedExploreState?.dataset?.type !== "funnel") return null;
    return buildFunnelTableData(
      exploration,
      submittedExploreState,
      getFactTableById,
      compareEnabled ? comparisonExploration : null,
      comparisonAlignment,
    );
  }, [
    exploration,
    submittedExploreState,
    getFactTableById,
    compareEnabled,
    comparisonExploration,
    comparisonAlignment,
  ]);

  const journeyTableData = useMemo(() => {
    if (submittedExploreState?.dataset?.type !== "journey") return null;
    return buildJourneyTableData(exploration, submittedExploreState);
  }, [exploration, submittedExploreState]);

  const renderOpts: RenderOpts = useMemo(
    () => getExplorationRenderOpts(submittedExploreState, getFactMetricById),
    [submittedExploreState, getFactMetricById],
  );

  const valueFormats = useMemo(
    () =>
      getExplorerValueFormats(
        submittedExploreState,
        renderOpts,
        getFactMetricById,
        getFactTableById,
      ),
    [submittedExploreState, renderOpts, getFactMetricById, getFactTableById],
  );

  const columns = useMemo(
    () => buildExplorationColumns(submittedExploreState, renderOpts),
    [submittedExploreState, renderOpts],
  );

  const hasAnyRatio = useMemo(
    () => columns.some((c) => c.kind === "metric" && c.sub !== "single"),
    [columns],
  );

  const firstDimensionIsDate = useMemo(
    () => submittedExploreState?.dimensions?.[0]?.dimensionType === "date",
    [submittedExploreState],
  );

  const tableCompareActive = useMemo(
    () =>
      Boolean(compareEnabled && comparisonExploration?.result?.rows?.length),
    [compareEnabled, comparisonExploration?.result?.rows?.length],
  );

  const orderedColumnKeys = useMemo(() => {
    if (tableCompareActive) {
      const keys: string[] = [];
      columns.forEach((col, i) => {
        if (showsCurrentPeriodOnly(col)) {
          keys.push(col.key);
        } else if (isComparedMetricColumn(col)) {
          keys.push(`${col.key}__curr`, `${col.key}__prev`);
        }
        // Insert the previous-date column immediately after the current date
        // column so the two read as a parallel pair.
        if (i === 0 && firstDimensionIsDate) {
          keys.push(PREV_BUCKET_DATE_KEY);
        }
      });
      return keys;
    }
    return columns.map((c) => c.key);
  }, [tableCompareActive, columns, firstDimensionIsDate]);

  const compareColumnMetaByKey = useMemo(():
    | Record<string, ExplorationTableCompareColumnMeta>
    | undefined => {
    if (!tableCompareActive) return undefined;
    const meta: Record<string, ExplorationTableCompareColumnMeta> = {};
    for (const col of columns) {
      if (!isComparedMetricColumn(col)) continue;
      const prevKey = `${col.key}__prev`;
      const currKey = `${col.key}__curr`;
      const trendKey = `${col.key}__trend`;
      meta[prevKey] = { compareCell: "previous" };
      meta[currKey] = { compareCell: "current", trendRowKey: trendKey };
    }
    return meta;
  }, [tableCompareActive, columns]);

  // Compare metric columns are labelled "Current" / "Previous"; the specific
  // windows are conveyed by the current date column and the dedicated previous
  // date column beside it.
  const compareHeadings = useMemo(() => {
    if (!tableCompareActive || !submittedExploreState) return null;
    return { currHeading: "Current", prevHeading: "Previous" };
  }, [tableCompareActive, submittedExploreState]);

  const columnLabels = useMemo(() => {
    if (submittedExploreState && compareHeadings) {
      const { prevHeading, currHeading } = compareHeadings;
      const labels: string[] = [];
      columns.forEach((col, i) => {
        if (showsCurrentPeriodOnly(col)) {
          labels.push(col.label);
        } else if (isComparedMetricColumn(col)) {
          const label = comparedColumnLabel(submittedExploreState, col);
          labels.push(`${label} — ${currHeading}`, `${label} — ${prevHeading}`);
        }
        if (i === 0 && firstDimensionIsDate) {
          labels.push(`${columns[0].label} (previous)`);
        }
      });
      return labels;
    }
    return columns.map((c) => c.label);
  }, [columns, submittedExploreState, compareHeadings, firstDimensionIsDate]);

  // The on-screen columns already include the dedicated previous-date column,
  // so the CSV mirrors them directly.
  const csvColumnKeys = useMemo(
    () => (tableCompareActive ? orderedColumnKeys : undefined),
    [tableCompareActive, orderedColumnKeys],
  );

  const csvColumnLabels = useMemo(
    () => (tableCompareActive ? columnLabels : undefined),
    [tableCompareActive, columnLabels],
  );

  const headerStructure = useMemo((): HeaderStructure | null => {
    if (submittedExploreState && compareHeadings) {
      const { prevHeading, currHeading } = compareHeadings;
      const row1: { label: string; colSpan?: number; rowSpan?: number }[] = [];
      const row2Labels: string[] = [];
      columns.forEach((col, i) => {
        if (showsCurrentPeriodOnly(col)) {
          row1.push({ label: col.label, rowSpan: 2 });
        } else if (isComparedMetricColumn(col)) {
          row1.push({
            label: comparedColumnLabel(submittedExploreState, col),
            colSpan: 2,
          });
          row2Labels.push(currHeading, prevHeading);
        }
        // Dedicated previous-date column, mirroring orderedColumnKeys.
        if (i === 0 && firstDimensionIsDate) {
          row1.push({ label: `${columns[0].label} (previous)`, rowSpan: 2 });
        }
      });
      return { row1, row2Labels };
    }

    if (!hasAnyRatio) return null;
    const row1: { label: string; colSpan?: number; rowSpan?: number }[] = [];
    const row2Labels: string[] = [];
    for (const col of columns) {
      // Columns with no Numerator / Denominator / Value parts span both
      // header rows; only ratio metrics have them.
      if (col.kind !== "metric" || col.sub === "single") {
        row1.push({ label: col.label, rowSpan: 2 });
        continue;
      }
      const metricName = metricColumnName(submittedExploreState, col);
      if (col.sub === "numerator") {
        row1.push({ label: metricName, colSpan: 3 });
      }
      row2Labels.push(
        col.sub === "numerator"
          ? "Numerator"
          : col.sub === "denominator"
            ? "Denominator"
            : "Value",
      );
    }
    return { row1, row2Labels };
  }, [
    hasAnyRatio,
    columns,
    submittedExploreState,
    compareHeadings,
    firstDimensionIsDate,
  ]);

  const resolvedGranularity = useMemo((): ResolvedGranularity | null => {
    if (!submittedExploreState) return null;
    const dateDimension = submittedExploreState.dimensions?.find(
      (d) => d.dimensionType === "date",
    );
    if (!dateDimension) return null;
    const dateRange = calculateProductAnalyticsDateRange(
      submittedExploreState.dateRange,
    );
    return getDateGranularity(dateDimension.dateGranularity, dateRange);
  }, [submittedExploreState]);

  const rowData = useMemo(() => {
    const rawRows = exploration?.result?.rows ?? [];
    const isTimeseries =
      submittedExploreState?.dimensions?.[0]?.dimensionType === "date";

    const sortedRows = sortExplorationRows(rawRows, isTimeseries, renderOpts);

    const hasNoDimensions =
      !submittedExploreState?.dimensions ||
      submittedExploreState.dimensions.length === 0;

    const fmtCtx = {
      resolvedGranularity,
      submittedExploreState,
      hasNoDimensions,
    };

    if (tableCompareActive && comparisonExploration?.result?.rows) {
      const cmpSorted = sortExplorationRows(
        comparisonExploration.result.rows,
        isTimeseries,
        renderOpts,
      );
      const getAlignedCmpRow = buildAlignedComparisonRowLookup(
        sortedRows,
        cmpSorted,
        isTimeseries,
        comparisonAlignment,
        exploration && submittedExploreState
          ? getCurrentBucketXValues(
              exploration,
              submittedExploreState,
              renderOpts,
            )
          : sortedRows.map((r) => String(r.dimensions[0] ?? "")),
      );
      return sortedRows.map((row, idx) => {
        // Pair by dimension key for both timeseries and categorical charts.
        // Positional pairing (cmpSorted[idx]) would mis-match categories when
        // the two periods sort differently (e.g. "USA" current vs "Canada" prev).
        const cmpRow = getAlignedCmpRow(row.dimensions);
        const entries: [string, unknown][] = [];
        // Aligned previous-period bucket date for this row (timeseries only),
        // rendered as the dedicated previous-date column beside the current one.
        if (firstDimensionIsDate) {
          const prevDim0 = cmpRow?.dimensions?.[0] ?? null;
          entries.push([
            PREV_BUCKET_DATE_KEY,
            typeof prevDim0 === "string" && resolvedGranularity
              ? formatDateByGranularity(
                  parseWarehouseDate(prevDim0),
                  resolvedGranularity,
                )
              : null,
          ] as const);
        }
        for (const col of columns) {
          if (showsCurrentPeriodOnly(col)) {
            const raw = getExplorationCellValue(row, col, renderOpts);
            entries.push([
              col.key,
              formatCellForTable(raw, col, fmtCtx),
            ] as const);
            continue;
          }
          if (isComparedMetricColumn(col)) {
            const rawCurr = getExplorationCellValue(row, col, renderOpts);
            const rawPrev = cmpRow
              ? getExplorationCellValue(cmpRow, col, renderOpts)
              : null;
            const prevKey = `${col.key}__prev`;
            const currKey = `${col.key}__curr`;
            const trendKey = `${col.key}__trend`;
            let trend: number | null = null;
            const serverRow = serverTableTrendsByRow?.[idx];
            if (serverRow && trendKey in serverRow) {
              trend = serverRow[trendKey] ?? null;
            } else if (
              typeof rawPrev === "number" &&
              typeof rawCurr === "number" &&
              rawPrev !== 0
            ) {
              // Magnitude, matching the server and the big number. A signed
              // denominator inverts the arrow for negative metrics.
              trend = ((rawCurr - rawPrev) / Math.abs(rawPrev)) * 100;
            }
            entries.push(
              [currKey, formatCellForTable(rawCurr, col, fmtCtx)] as const,
              [prevKey, formatCellForTable(rawPrev, col, fmtCtx)] as const,
              [trendKey, trend] as const,
            );
          }
        }
        return Object.fromEntries(entries) as Record<string, unknown>;
      });
    }

    return sortedRows.map((row) => {
      const entries = columns.map((col) => {
        const raw = getExplorationCellValue(row, col, renderOpts);
        return [col.key, formatCellForTable(raw, col, fmtCtx)] as const;
      });
      return Object.fromEntries(entries) as Record<string, unknown>;
    });
  }, [
    columns,
    comparisonExploration?.result?.rows,
    comparisonAlignment,
    exploration,
    firstDimensionIsDate,
    renderOpts,
    resolvedGranularity,
    serverTableTrendsByRow,
    submittedExploreState,
    tableCompareActive,
  ]);

  const explorationReturnedNoData = useMemo(() => {
    if (!exploration?.result?.rows?.length) return true;
    return exploration.result.rows.every(
      (r) => !(r.values?.length || r.steps?.length || r.journey),
    );
  }, [exploration?.result?.rows]);

  const columnFormats = useMemo(() => {
    const textKeys: string[] = [];
    const numberKeyGroups: string[][] = [];
    for (const col of columns) {
      if (col.kind === "dimension") {
        textKeys.push(col.key);
      } else if (tableCompareActive && col.kind === "metric") {
        // Current and previous share decimals so the pair reads consistently.
        if (isComparedMetricColumn(col)) {
          numberKeyGroups.push([`${col.key}__curr`, `${col.key}__prev`]);
        }
      } else {
        numberKeyGroups.push([col.key]);
      }
    }
    if (tableCompareActive && firstDimensionIsDate) {
      textKeys.push(PREV_BUCKET_DATE_KEY);
    }
    const formats = buildExplorationTableColumnFormats(
      rowData,
      textKeys,
      numberKeyGroups,
    );
    for (const col of columns) {
      const format = getExplorationColumnFormat(col, valueFormats);
      if (format === null) continue;
      for (const key of [col.key, `${col.key}__curr`, `${col.key}__prev`]) {
        const numberFormat = formats[key];
        if (numberFormat?.type === "number") {
          formats[key] = {
            type: "value",
            format,
            currency: displayCurrency,
            fractionDigits: numberFormat.fractionDigits,
          };
        }
      }
    }
    return formats;
  }, [
    columns,
    rowData,
    tableCompareActive,
    firstDimensionIsDate,
    valueFormats,
    displayCurrency,
  ]);

  if (funnelTableData) return funnelTableData;
  if (journeyTableData) return journeyTableData;

  return {
    rowData,
    orderedColumnKeys,
    columnLabels,
    headerStructure,
    explorationReturnedNoData,
    tableCompareActive,
    columnFormats,
    ...(tableCompareActive
      ? { csvColumnKeys, csvColumnLabels, compareColumnMetaByKey }
      : {}),
  };
}
