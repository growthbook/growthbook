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
  formatCurrency,
  formatPercent,
  getColumnRefNumberFormat,
  getFactMetricValueNumberFormat,
  getNumberFormatFormatter,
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

// Unlike experiment results, a count of distinct amounts stays a count.
function getColumnRefNumberFormatForExplorer(
  columnRef: ColumnRef | null,
  getFactTableById: (id: string) => FormatFactTable | null,
): NumberFormat {
  if (columnRef?.aggregation === "count distinct") return "";
  return getColumnRefNumberFormat(columnRef, getFactTableById);
}

function getMetricValueFormats(
  metric: FormatMetric,
  getFactTableById: (id: string) => FormatFactTable | null,
): ExplorerValueFormats {
  switch (metric.metricType) {
    case "mean":
    case "quantile":
    case "ratio": {
      const refFormat = (columnRef: ColumnRef | null) =>
        getColumnRefNumberFormatForExplorer(columnRef, getFactTableById) ||
        null;
      return {
        value:
          getFactMetricValueNumberFormat(
            metric,
            getFactTableById,
            getColumnRefNumberFormatForExplorer,
          ) || null,
        numerator: refFormat(metric.numerator),
        denominator:
          metric.metricType === "ratio" ? refFormat(metric.denominator) : null,
      };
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

function formatCompactCurrency(value: number, currency: string): string {
  // Below the first abbreviation, a fractional amount keeps both decimals:
  // "$0.50", not "$0.5".
  const showCents = Math.abs(value) < 1000 && !Number.isInteger(value);
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency,
    notation: "compact",
    minimumFractionDigits: showCents ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(value);
}

/**
 * Formats a number in a value format. Plain numbers use `formatPlain`, each
 * surface's own number formatter. `compact` shortens large currency amounts
 * for big numbers: "$1.2M". `fractionDigits` fixes a currency amount's or
 * percentage's decimals so a table column's cells align.
 */
export function formatExplorerValue(
  value: number,
  format: ExplorerValueFormat,
  {
    currency,
    compact = false,
    fractionDigits,
    formatPlain,
  }: {
    currency: string;
    compact?: boolean;
    fractionDigits?: number;
    formatPlain: (value: number) => string;
  },
): string {
  switch (format) {
    case null:
      return formatPlain(value);
    case "currency":
      if (compact && (value === 0 || Math.abs(value) >= 1000)) {
        return formatCompactCurrency(value, currency);
      }
      return formatCurrency(value, {
        currency,
        ...(fractionDigits !== undefined
          ? {
              minimumFractionDigits: fractionDigits,
              maximumFractionDigits: fractionDigits,
            }
          : {}),
      });
    case "percent":
      if (fractionDigits === undefined) return formatPercent(value);
      return formatPercent(value, {
        maximumSignificantDigits: undefined,
        minimumFractionDigits: fractionDigits,
        maximumFractionDigits: fractionDigits,
      });
    case "time:seconds":
    case "time:milliseconds":
    case "memory:bytes":
    case "memory:kilobytes":
      return getNumberFormatFormatter(format)(value);
    default: {
      const exhaustiveCheck: never = format;
      return exhaustiveCheck;
    }
  }
}

const AXIS_UNITS: Partial<Record<Exclude<ExplorerValueFormat, null>, string>> =
  {
    "time:seconds": "seconds",
    "time:milliseconds": "milliseconds",
    "memory:bytes": "bytes",
    "memory:kilobytes": "kilobytes",
  };

/**
 * Formats a value-axis tick so every tick on the axis reads in one notation.
 * Durations and sizes stay plain numbers: their formatters change unit with
 * magnitude, so the unit goes in the axis title instead (`getAxisTitleWithUnit`).
 */
export function formatExplorerAxisTick(
  value: number,
  format: ExplorerValueFormat,
  {
    currency,
    formatPlain,
  }: { currency: string; formatPlain: (value: number) => string },
): string {
  if (format === "currency") return formatCompactCurrency(value, currency);
  if (format !== null && AXIS_UNITS[format]) return formatPlain(value);
  return formatExplorerValue(value, format, { currency, formatPlain });
}

/**
 * A value axis's title, naming the unit its plain-number ticks are in. A title
 * the user hid stays hidden.
 */
export function getAxisTitleWithUnit(
  title: string,
  format: ExplorerValueFormat,
  titleHidden: boolean,
): string {
  const unit = format !== null ? AXIS_UNITS[format] : undefined;
  if (!unit || titleHidden) return title;
  if (!title) return unit.charAt(0).toUpperCase() + unit.slice(1);
  return `${title} (${unit})`;
}
