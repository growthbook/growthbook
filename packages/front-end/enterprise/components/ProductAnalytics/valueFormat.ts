import type {
  FactMetricInterface,
  FactTableInterface,
} from "shared/types/fact-table";
import type {
  ExplorationColumn,
  ExplorationRenderOpts,
  ValueAxis,
} from "shared/enterprise";
import { getColumnRefNumberFormat } from "shared/experiments";
import { datasetHasValues } from "shared/validators";
import type { ExplorationConfig } from "shared/validators";
import {
  formatCurrency,
  formatNumber,
  formatPercent,
  getFactMetricValueNumberFormat,
  getNumberFormatFormatter,
  type MetricValueNumberFormat,
} from "@/services/metrics";

/**
 * How a value's numbers display: its Fact Table column's format, a percentage,
 * or "" for a plain number.
 */
export type ExplorerValueFormat = MetricValueNumberFormat;

/** The formats of one dataset value's numbers. */
export type ExplorerValueFormats = {
  /** The value the chart, big number and table show. */
  value: ExplorerValueFormat;
  /** A ratio's Numerator and Denominator table columns. */
  numerator: ExplorerValueFormat;
  denominator: ExplorerValueFormat;
};

const PLAIN: ExplorerValueFormats = {
  value: "",
  numerator: "",
  denominator: "",
};

type FormatFactTable = Pick<FactTableInterface, "columns">;
type FormatMetric = Pick<
  FactMetricInterface,
  "metricType" | "numerator" | "denominator" | "displayAsPercentage"
>;

function getMetricValueFormats(
  metric: FormatMetric,
  getFactTableById: (id: string) => FormatFactTable | null,
): ExplorerValueFormats {
  switch (metric.metricType) {
    case "mean":
    case "quantile":
    case "ratio":
      return {
        value: getFactMetricValueNumberFormat(metric, getFactTableById),
        numerator: getColumnRefNumberFormat(metric.numerator, getFactTableById),
        denominator:
          metric.metricType === "ratio"
            ? getColumnRefNumberFormat(metric.denominator, getFactTableById)
            : "",
      };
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
  if (!onAxis.length) return "";
  const first = onAxis[0].value;
  return onAxis.every((format) => format.value === first) ? first : "";
}

/** The format of a result-table column's cells. */
export function getExplorationColumnFormat(
  col: ExplorationColumn,
  formats: ExplorerValueFormats[],
): ExplorerValueFormat {
  if (col.kind !== "metric") return "";
  const valueFormats = formats[col.metricIndex];
  if (!valueFormats) return "";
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
    formatPlain = formatNumber,
  }: {
    currency: string;
    compact?: boolean;
    fractionDigits?: number;
    formatPlain?: (value: number) => string;
  },
): string {
  if (format === "") return formatPlain(value);
  if (format === "currency") {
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
  }
  if (format === "percent" && fractionDigits !== undefined) {
    return formatPercent(value, {
      maximumSignificantDigits: undefined,
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    });
  }
  return getNumberFormatFormatter(format)(value);
}

const AXIS_UNITS: Partial<Record<ExplorerValueFormat, string>> = {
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
  if (AXIS_UNITS[format]) return formatPlain(value);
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
  const unit = AXIS_UNITS[format];
  if (!unit || titleHidden) return title;
  if (!title) return unit.charAt(0).toUpperCase() + unit.slice(1);
  return `${title} (${unit})`;
}
