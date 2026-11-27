import { SqlDialect } from "shared/types/sql";
import type {
  DimensionColumnData,
  FactMetricData,
} from "shared/types/integrations";
import type { FactTableInterface } from "shared/types/fact-table";

export function getSwitchbackStatisticsFactMetricCTE(
  dialect: SqlDialect,
  {
    baseIdType,
    metricData,
    dimensionCols,
    factTablesWithIndices,
    percentileTableIndices,
    controlVariationId,
    treatmentVariationId,
  }: {
    baseIdType: string;
    metricData: FactMetricData[];
    dimensionCols: DimensionColumnData[];
    factTablesWithIndices: { factTable: FactTableInterface; index: number }[];
    percentileTableIndices: Set<number>;
    controlVariationId: string;
    treatmentVariationId: string;
  },
): string {
  const meanMetrics = metricData.filter(
    (d) => !d.ratioMetric && !d.quantileMetric && !d.funnelMetric,
  );

  // Variation ids are user-controlled strings compared against the `variation`
  // column; escape them per-dialect.
  const control = `'${dialect.escapeStringLiteral(controlVariationId)}'`;
  const treatment = `'${dialect.escapeStringLiteral(treatmentVariationId)}'`;

  const dimSelect = (a: string) =>
    dimensionCols.map((d) => `, ${a}.${d.alias} AS ${d.alias}`).join("");
  const dimBareSelect = () =>
    dimensionCols.map((d) => `, ${d.alias} AS ${d.alias}`).join("");
  const dimBareGroup = () => dimensionCols.map((d) => `, ${d.alias}`).join("");
  const dimGroupBy = () =>
    dimensionCols.length
      ? `GROUP BY ${dimensionCols.map((d) => d.alias).join(", ")}`
      : "";
  const dimJoinOn = (a: string, b: string) =>
    dimensionCols.length
      ? dimensionCols
          .map((d) => `${a}.${d.alias} = ${b}.${d.alias}`)
          .join(" AND ")
      : "1 = 1";

  // Replicate the statistics CTE's source-join block so compound metrics that
  // span fact tables still resolve, and percentile caps cross-join per source.
  const sourceJoins = factTablesWithIndices
    .map(({ index }) => {
      const suffix = `${index === 0 ? "" : index}`;
      return `
        ${
          index === 0
            ? ""
            : `LEFT JOIN __userMetricAgg${suffix} m${suffix} ON (
          m${suffix}.${baseIdType} = m.${baseIdType}
        )`
        }
        ${
          percentileTableIndices.has(index)
            ? `CROSS JOIN __capValue${suffix} cap${suffix}`
            : ""
        }`;
    })
    .join("\n");

  // Both arms present in a period (NULL arm counts fail the comparison).
  const validPeriod = (prefix = "") => `${prefix}n_c > 0 AND ${prefix}n_t > 0`;

  return `
    -- Switchback estimator (mean-type): per-period arm means averaged across
    -- periods, emitting (control_mean, treatment_mean, effect) and their full
    -- 3x3 Liang-Zeger (user-clustered) sandwich covariance.
    , __sbCell AS (
      SELECT
        m.variation AS variation
        , m.period_index AS period_index
        , m.${baseIdType} AS ${baseIdType}
        ${dimSelect("m")}
        ${meanMetrics
          .map((d) => `, ${d.capCoalesceMetric} AS ${d.alias}_v`)
          .join("")}
      FROM __userMetricAgg m
      ${sourceJoins}
    )
    , __sbPeriodArm AS (
      -- Arm size and metric sum per (period, variation[, dimension]).
      SELECT
        variation AS variation
        , period_index AS period_index
        ${dimBareSelect()}
        , ${dialect.castToFloat("COUNT(*)")} AS arm_n
        ${meanMetrics
          .map(
            (d) =>
              `, ${dialect.castToFloat(`SUM(${d.alias}_v)`)} AS ${d.alias}_arm_sum`,
          )
          .join("")}
      FROM __sbCell
      GROUP BY
        variation
        , period_index
        ${dimBareGroup()}
    )
    , __sbPeriod AS (
      -- Pivot the two arms side by side per period[, dimension].
      SELECT
        period_index AS period_index
        ${dimBareSelect()}
        , MAX(${dialect.ifElse(`variation = ${control}`, "arm_n", "NULL")}) AS n_c
        , MAX(${dialect.ifElse(`variation = ${treatment}`, "arm_n", "NULL")}) AS n_t
        ${meanMetrics
          .map(
            (d) => `
        , MAX(${dialect.ifElse(`variation = ${control}`, `${d.alias}_arm_sum`, "NULL")}) AS ${d.alias}_s_c
        , MAX(${dialect.ifElse(`variation = ${treatment}`, `${d.alias}_arm_sum`, "NULL")}) AS ${d.alias}_s_t`,
          )
          .join("")}
      FROM __sbPeriodArm
      GROUP BY
        period_index
        ${dimBareGroup()}
    )
    , __sbEstimate AS (
      -- Point estimates: sum per-period control means and per-period effects
      -- over the periods where both arms are present. T = that period count.
      SELECT
        ${dialect.castToFloat(
          `SUM(${dialect.ifElse(validPeriod(), "1", "0")})`,
        )} AS t_periods
        ${dimBareSelect()}
        ${meanMetrics
          .map(
            (d) => `
        , SUM(${dialect.ifElse(
          validPeriod(),
          `${d.alias}_s_c / n_c`,
          "0",
        )}) AS ${d.alias}_control_sum
        , SUM(${dialect.ifElse(
          validPeriod(),
          `${d.alias}_s_t / n_t`,
          "0",
        )}) AS ${d.alias}_treatment_sum
        , SUM(${dialect.ifElse(
          validPeriod(),
          `${d.alias}_s_t / n_t - ${d.alias}_s_c / n_c`,
          "0",
        )}) AS ${d.alias}_effect_sum`,
          )
          .join("")}
      FROM __sbPeriod
      ${dimGroupBy()}
    )
    , __sbUnitScore AS (
      -- Per-cluster (unit) 3-vector scores a_c (control), d_c (treatment), and
      -- b_c (effect), before the 1/T scaling (applied as 1/T^2 on the
      -- (co)variances below). Today b_c = d_c - a_c by construction.
      SELECT
        c.${baseIdType} AS ${baseIdType}
        ${dimSelect("c")}
        ${meanMetrics
          .map((d) => {
            const resC = `(c.${d.alias}_v - p.${d.alias}_s_c / p.n_c) / p.n_c`;
            const resT = `(c.${d.alias}_v - p.${d.alias}_s_t / p.n_t) / p.n_t`;
            const valid = validPeriod("p.");
            const contribA = dialect.ifElse(
              `(${valid}) AND c.variation = ${control}`,
              resC,
              "0",
            );
            const contribD = dialect.ifElse(
              `(${valid}) AND c.variation = ${treatment}`,
              resT,
              "0",
            );
            const contribB = dialect.ifElse(
              `(${valid}) AND c.variation = ${control}`,
              `-1 * (${resC})`,
              dialect.ifElse(
                `(${valid}) AND c.variation = ${treatment}`,
                resT,
                "0",
              ),
            );
            return `
        , SUM(${contribA}) AS ${d.alias}_a
        , SUM(${contribD}) AS ${d.alias}_d
        , SUM(${contribB}) AS ${d.alias}_b`;
          })
          .join("")}
      FROM __sbCell c
      JOIN __sbPeriod p ON (c.period_index = p.period_index AND ${dimJoinOn(
        "c",
        "p",
      )})
      GROUP BY
        c.${baseIdType}
        ${dimBareGroup()}
    )
    , __sbCov AS (
      -- Cluster-robust meat: the six distinct per-cluster outer-product sums of
      -- the (a_c, d_c, b_c) = (control, treatment, effect) scores.
      SELECT
        ${dialect.castToFloat("COUNT(*)")} AS n_clusters
        ${dimBareSelect()}
        ${meanMetrics
          .map(
            (d) => `
        , ${dialect.castToFloat(`SUM(POWER(${d.alias}_a, 2))`)} AS ${d.alias}_vaa
        , ${dialect.castToFloat(`SUM(POWER(${d.alias}_d, 2))`)} AS ${d.alias}_vdd
        , ${dialect.castToFloat(`SUM(POWER(${d.alias}_b, 2))`)} AS ${d.alias}_vbb
        , ${dialect.castToFloat(`SUM(${d.alias}_a * ${d.alias}_d)`)} AS ${d.alias}_vad
        , ${dialect.castToFloat(`SUM(${d.alias}_a * ${d.alias}_b)`)} AS ${d.alias}_vab
        , ${dialect.castToFloat(`SUM(${d.alias}_d * ${d.alias}_b)`)} AS ${d.alias}_vdb`,
          )
          .join("")}
      FROM __sbUnitScore
      ${dimGroupBy()}
    )
    , __sbDisplay AS (
      -- Per-variation display: observation count and raw (capped) value sum.
      SELECT
        variation AS variation
        ${dimBareSelect()}
        , ${dialect.castToFloat("SUM(arm_n)")} AS users
        ${meanMetrics
          .map(
            (d) =>
              `, ${dialect.castToFloat(`SUM(${d.alias}_arm_sum)`)} AS ${d.alias}_sb_value`,
          )
          .join("")}
      FROM __sbPeriodArm
      GROUP BY
        variation
        ${dimBareGroup()}
    )
    SELECT
      disp.variation AS variation
      ${dimSelect("disp")}
      , disp.users AS users
      ${metricData
        .map((d) => {
          const id = `, ${dialect.castToString(`'${d.id}'`)} AS ${d.alias}_id`;
          if (d.ratioMetric || d.quantileMetric || d.funnelMetric) {
            return id;
          }
          const tp = `NULLIF(est.t_periods, 0)`;
          const t2 = `NULLIF(POWER(est.t_periods, 2), 0)`;
          return `${id}
      , disp.${d.alias}_sb_value AS ${d.alias}_sb_value
      , est.${d.alias}_control_sum / ${tp} AS ${d.alias}_sb_control_mean
      , est.${d.alias}_treatment_sum / ${tp} AS ${d.alias}_sb_treatment_mean
      , est.${d.alias}_effect_sum / ${tp} AS ${d.alias}_sb_effect
      , cov.${d.alias}_vaa / ${t2} AS ${d.alias}_sb_control_mean_variance
      , cov.${d.alias}_vdd / ${t2} AS ${d.alias}_sb_treatment_mean_variance
      , cov.${d.alias}_vbb / ${t2} AS ${d.alias}_sb_effect_variance
      , cov.${d.alias}_vad / ${t2} AS ${d.alias}_sb_control_treatment_covariance
      , cov.${d.alias}_vab / ${t2} AS ${d.alias}_sb_control_effect_covariance
      , cov.${d.alias}_vdb / ${t2} AS ${d.alias}_sb_treatment_effect_covariance`;
        })
        .join("")}
    FROM __sbDisplay disp
    LEFT JOIN __sbEstimate est ON (${dimJoinOn("disp", "est")})
    LEFT JOIN __sbCov cov ON (${dimJoinOn("disp", "cov")})
    `;
}
