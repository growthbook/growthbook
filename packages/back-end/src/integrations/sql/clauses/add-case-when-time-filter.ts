import {
  ExperimentMetricInterface,
  getDelayWindowHours,
} from "shared/experiments";
import type { MetricQuantileSettings } from "shared/types/fact-table";
import type { SqlDialect } from "shared/types/sql";

import { getConversionWindowClause } from "back-end/src/integrations/sql/clauses/conversion-window-clause";
import { addHours } from "back-end/src/integrations/sql/primitives/add-hours";

export function addCaseWhenTimeFilter(
  dialect: SqlDialect,
  {
    col,
    metric,
    overrideConversionWindows,
    endDate,
    metricQuantileSettings,
    metricTimestampColExpr,
    exposureTimestampColExpr,
    nextExposureTimestampColExpr,
  }: {
    col: string;
    metric: ExperimentMetricInterface;
    overrideConversionWindows: boolean;
    endDate: Date;
    metricQuantileSettings?: MetricQuantileSettings;
    metricTimestampColExpr: string;
    exposureTimestampColExpr: string;
    // Ends the window at the unit's next exposure. The metric delay shifts
    // this bound the same way it shifts the start of the window.
    nextExposureTimestampColExpr?: string;
  },
): string {
  return `${dialect.ifElse(
    `${getConversionWindowClause(
      dialect,
      exposureTimestampColExpr,
      metricTimestampColExpr,
      metric,
      endDate,
      overrideConversionWindows,
    )}
        ${metricQuantileSettings?.ignoreZeros && metricQuantileSettings?.type === "event" ? `AND ${col} != 0` : ""}
        ${
          nextExposureTimestampColExpr
            ? `AND (${nextExposureTimestampColExpr} IS NULL OR ${metricTimestampColExpr} < ${addHours(
                dialect,
                nextExposureTimestampColExpr,
                getDelayWindowHours(metric.windowSettings),
              )})`
            : ""
        }
      `,
    `${col}`,
    `NULL`,
  )}`;
}
