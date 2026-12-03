import type {
  ColumnRef,
  FactMetricInterface,
  FactTableInterface,
  NumberFormat,
} from "shared/types/fact-table";
import type {
  ExplorationColumn,
  ExplorationRenderOpts,
  ValueAxis,
} from "shared/enterprise";
import { datasetHasValues } from "shared/validators";
import type { ExplorationConfig } from "shared/validators";
import {
  formatBytes,
  formatCurrency,
  formatDurationMilliseconds,
  formatDurationSeconds,
  formatKilobytes,
  formatPercent,
} from "@/services/metrics";

/**
 * How a value's numbers display beyond a plain number: its Fact Table
 * column's format, or a percentage. Null is a plain number.
 */
export type ExplorerValueFormat = Exclude<NumberFormat, ""> | "percent" | null;

/** The formats of one dataset value's numbers. */
export type ExplorerValueFormats = {
  /** The value the chart, big number and table show. */
  value: ExplorerValueFormat;
  /** A ratio's Numerator and Denominator table columns. */
  numerator: ExplorerValueFormat;
  denominator: ExplorerValueFormat;
};

const PLAIN: ExplorerValueFormats = {
  value: null,
  numerator: null,
  denominator: null,
};

type FormatFactTable = Pick<FactTableInterface, "columns">;
type FormatMetric = Pick<
  FactMetricInterface,
  "metricType" | "numerator" | "denominator" | "displayAsPercentage"
>;

const COUNT_COLUMNS = ["$$count", "$$distinctUsers", "$$distinctDates"];

function getColumnRefFormat(
  columnRef: ColumnRef | null | undefined,
  getFactTableById: (id: string) => FormatFactTable | null,
): ExplorerValueFormat {
  if (!columnRef || COUNT_COLUMNS.includes(columnRef.column)) return null;
  // A count of distinct amounts is a count, not an amount.
  if (columnRef.aggregation === "count distinct") return null;
  const column = getFactTableById(columnRef.factTableId)?.columns?.find(
    (c) => c.column === columnRef.column,
  );
  return column?.numberFormat || null;
}

function getMetricValueFormats(
  metric: FormatMetric,
  getFactTableById: (id: string) => FormatFactTable | null,
): ExplorerValueFormats {
  switch (metric.metricType) {
    case "mean":
    case "quantile": {
      const format = getColumnRefFormat(metric.numerator, getFactTableById);
      return { value: format, numerator: format, denominator: null };
    }
    // Matches experiment results (`getExperimentMetricFormatter`).
    case "ratio": {
      const numerator = getColumnRefFormat(metric.numerator, getFactTableById);
      const denominator = getColumnRefFormat(
        metric.denominator,
        getFactTableById,
      );
      let value = numerator;
      if (metric.displayAsPercentage) {
        value = "percent";
      } else if (numerator === denominator) {
        // The same unit cancels out: revenue / cost is a plain number.
        value = null;
      }
      return { value, numerator, denominator };
    }
    // Counts of units or days.
    case "proportion":
    case "retention":
    case "dailyParticipation":
    case "funnel":
    case "compound":
      return PLAIN;
    default: {
      const exhaustiveCheck: never = metric.metricType;
      return exhaustiveCheck;
    }
  }
}

/**
 * The format of each dataset value's numbers, index-aligned with
 * `dataset.values`. Only metric values have one: a mean or quantile takes its
 * numerator column's format in every Show as mode but "% of Population".
 */
export function getExplorerValueFormats(
  config: ExplorationConfig | null,
  renderOpts: ExplorationRenderOpts,
  getFactMetricById: (id: string) => FormatMetric | null,
  getFactTableById: (id: string) => FormatFactTable | null,
): ExplorerValueFormats[] {
  if (!datasetHasValues(config?.dataset)) return [];
  return config.dataset.values.map((value, i) => {
    if (value.type !== "metric") return PLAIN;
    if (renderOpts.values[i]?.showAs === "percent_of_population") return PLAIN;
    const metric: FormatMetric | null =
      value.draftMetric ?? getFactMetricById(value.metricId);
    if (!metric) return PLAIN;
    return getMetricValueFormats(metric, getFactTableById);
  });
}

/**
 * The format of a value axis's tick labels: the one every value drawn on it
 * shares, otherwise plain numbers.
 */
export function getValueAxisFormat(
  formats: ExplorerValueFormats[],
  renderOpts: ExplorationRenderOpts,
  axis: ValueAxis,
): ExplorerValueFormat {
  const onAxis = formats.filter(
    (_format, i) => (renderOpts.values[i]?.valueAxis ?? "primary") === axis,
  );
  if (!onAxis.length) return null;
  const first = onAxis[0].value;
  return onAxis.every((format) => format.value === first) ? first : null;
}

/** The format of a result-table column's cells. */
export function getExplorationColumnFormat(
  col: ExplorationColumn,
  formats: ExplorerValueFormats[],
): ExplorerValueFormat {
  if (col.kind !== "metric") return null;
  const valueFormats = formats[col.metricIndex];
  if (!valueFormats) return null;
  if (col.sub === "numerator") return valueFormats.numerator;
  if (col.sub === "denominator") return valueFormats.denominator;
  return valueFormats.value;
}

/**
 * Formats a number in a value format. Plain numbers use `formatPlain`, each
 * surface's own number formatter. `compact` shortens currency amounts for axis
 * ticks and big numbers: "$1.2M", and "$0" rather than "$0.00".
 */
export function formatExplorerValue(
  value: number,
  format: ExplorerValueFormat,
  {
    currency,
    compact = false,
    formatPlain,
  }: {
    currency: string;
    compact?: boolean;
    formatPlain: (value: number) => string;
  },
): string {
  switch (format) {
    case null:
      return formatPlain(value);
    case "currency":
      if (compact && (value === 0 || Math.abs(value) >= 1000)) {
        return new Intl.NumberFormat(undefined, {
          style: "currency",
          currency,
          notation: "compact",
          maximumFractionDigits: 2,
        }).format(value);
      }
      return formatCurrency(value, { currency });
    case "percent":
      return formatPercent(value);
    case "time:seconds":
      return formatDurationSeconds(value);
    case "time:milliseconds":
      return formatDurationMilliseconds(value);
    case "memory:bytes":
      return formatBytes(value);
    case "memory:kilobytes":
      return formatKilobytes(value);
    default: {
      const exhaustiveCheck: never = format;
      return exhaustiveCheck;
    }
  }
}
