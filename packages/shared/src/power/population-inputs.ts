import { PopulationDataInterface } from "shared/types/population-data";
import { daysBetween } from "../dates";
import { meanVarianceFromSums, ratioVarianceFromSums } from "../util";

export type PopulationMetricInputs =
  | { conversionRate: number }
  | { mean: number; standardDeviation: number };

export type PopulationInputs = {
  usersPerWeek: number;
  // A metric the query returned no row for has no entry
  metrics: Record<string, PopulationMetricInputs>;
};

export function getPopulationInputs(
  populationData: Pick<
    PopulationDataInterface,
    "metrics" | "units" | "startDate" | "endDate"
  >,
  metricTypes: Record<string, "mean" | "binomial">,
): PopulationInputs {
  const metrics: Record<string, PopulationMetricInputs> = {};

  Object.entries(metricTypes).forEach(([id, type]) => {
    const queryMetric = populationData.metrics.find((m) => m.metricId === id);
    if (!queryMetric) return;

    const mdata = queryMetric.data;

    const isRatioMetric =
      mdata.denominator_sum ||
      mdata.denominator_sum_squares ||
      mdata.main_denominator_sum_product;

    if (isRatioMetric && type === "mean") {
      const variance = ratioVarianceFromSums({
        numerator_sum: mdata.main_sum,
        numerator_sum_squares: mdata.main_sum_squares,
        denominator_sum: mdata.denominator_sum ?? 0,
        denominator_sum_squares: mdata.denominator_sum_squares ?? 0,
        numerator_denominator_sum_product:
          mdata.main_denominator_sum_product ?? 0,
        n: mdata.count,
      });
      metrics[id] = {
        mean: mdata.main_sum / (mdata.denominator_sum ?? 0),
        standardDeviation: Math.sqrt(variance),
      };
      return;
    }

    const mean = (mdata.count ?? 0) === 0 ? 0 : mdata.main_sum / mdata.count;

    if (type === "binomial") {
      metrics[id] = { conversionRate: mean };
      return;
    }

    const variance = meanVarianceFromSums(
      mdata.main_sum,
      mdata.main_sum_squares,
      mdata.count,
    );
    metrics[id] = { mean, standardDeviation: Math.sqrt(variance) };
  });

  const lookbackWeeks =
    daysBetween(populationData.startDate, populationData.endDate) / 7;
  const usersPerWeek = Math.round(
    populationData.units.reduce((r, u) => r + u.count, 0) /
      (lookbackWeeks || 1),
  );

  return { usersPerWeek: isNaN(usersPerWeek) ? 0 : usersPerWeek, metrics };
}
