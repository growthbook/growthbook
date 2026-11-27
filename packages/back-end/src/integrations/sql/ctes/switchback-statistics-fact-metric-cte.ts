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
  const ratioMetrics = metricData.filter(
    (d) => d.ratioMetric && !d.quantileMetric && !d.funnelMetric,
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

  // Per-cluster residual score of one value column for one arm:
  //   arm cells contribute (cell - arm_period_mean) / n_arm, others 0.
  const armScore = (
    cellCol: string,
    armMeanSumCol: string,
    nCol: string,
    armLit: string,
  ) =>
    dialect.ifElse(
      `(${validPeriod("p.")}) AND c.variation = ${armLit}`,
      `(c.${cellCol} - p.${armMeanSumCol} / p.${nCol}) / p.${nCol}`,
      "0",
    );

  return `
    -- Switchback estimator: per-period arm means averaged across the periods
    -- where both arms are present, with a Liang-Zeger (user-clustered) sandwich
    -- covariance. One (unit, period) cell = one observation; the cluster is the
    -- unit. Mean metrics emit (control_mean, treatment_mean, effect) + 3x3;
    -- ratio metrics emit the four arm means + 4x4 (contrast done in gbstats).
    , __sbCell AS (
      SELECT
        m.variation AS variation
        , m.period_index AS period_index
        , m.${baseIdType} AS ${baseIdType}
        ${dimSelect("m")}
        ${meanMetrics
          .map((d) => `, ${d.capCoalesceMetric} AS ${d.alias}_v`)
          .join("")}
        ${ratioMetrics
          .map(
            (d) => `
        , ${d.capCoalesceMetric} AS ${d.alias}_vn
        , ${d.capCoalesceDenominator} AS ${d.alias}_vd`,
          )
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
        ${ratioMetrics
          .map(
            (d) => `
        , ${dialect.castToFloat(`SUM(${d.alias}_vn)`)} AS ${d.alias}_arm_num
        , ${dialect.castToFloat(`SUM(${d.alias}_vd)`)} AS ${d.alias}_arm_den`,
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
        ${ratioMetrics
          .map(
            (d) => `
        , MAX(${dialect.ifElse(`variation = ${control}`, `${d.alias}_arm_num`, "NULL")}) AS ${d.alias}_num_c
        , MAX(${dialect.ifElse(`variation = ${treatment}`, `${d.alias}_arm_num`, "NULL")}) AS ${d.alias}_num_t
        , MAX(${dialect.ifElse(`variation = ${control}`, `${d.alias}_arm_den`, "NULL")}) AS ${d.alias}_den_c
        , MAX(${dialect.ifElse(`variation = ${treatment}`, `${d.alias}_arm_den`, "NULL")}) AS ${d.alias}_den_t`,
          )
          .join("")}
      FROM __sbPeriodArm
      GROUP BY
        period_index
        ${dimBareGroup()}
    )
    , __sbEstimate AS (
      -- Point estimates: sum per-period arm means over the periods where both
      -- arms are present. T = that period count.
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
        ${ratioMetrics
          .map(
            (d) => `
        , SUM(${dialect.ifElse(validPeriod(), `${d.alias}_num_c / n_c`, "0")}) AS ${d.alias}_numc_sum
        , SUM(${dialect.ifElse(validPeriod(), `${d.alias}_num_t / n_t`, "0")}) AS ${d.alias}_numt_sum
        , SUM(${dialect.ifElse(validPeriod(), `${d.alias}_den_c / n_c`, "0")}) AS ${d.alias}_denc_sum
        , SUM(${dialect.ifElse(validPeriod(), `${d.alias}_den_t / n_t`, "0")}) AS ${d.alias}_dent_sum`,
          )
          .join("")}
      FROM __sbPeriod
      ${dimGroupBy()}
    )
    , __sbUnitScore AS (
      -- Per-cluster (unit) scores, before the 1/T scaling (applied as 1/T^2 on
      -- the (co)variances below). Mean: a_c (control), d_c (treatment), b_c
      -- (effect; = d_c - a_c today). Ratio: four arm-mean scores.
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
        ${ratioMetrics
          .map(
            (d) => `
        , SUM(${armScore(`${d.alias}_vn`, `${d.alias}_num_c`, "n_c", control)}) AS ${d.alias}_snc
        , SUM(${armScore(`${d.alias}_vn`, `${d.alias}_num_t`, "n_t", treatment)}) AS ${d.alias}_snt
        , SUM(${armScore(`${d.alias}_vd`, `${d.alias}_den_c`, "n_c", control)}) AS ${d.alias}_sdc
        , SUM(${armScore(`${d.alias}_vd`, `${d.alias}_den_t`, "n_t", treatment)}) AS ${d.alias}_sdt`,
          )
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
      -- Cluster-robust meat: per-cluster outer-product sums. Mean: the six
      -- distinct entries of the (a, d, b) 3x3. Ratio: the ten distinct entries
      -- of the (snc, snt, sdc, sdt) 4x4.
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
        ${ratioMetrics
          .map(
            (d) => `
        , ${dialect.castToFloat(`SUM(POWER(${d.alias}_snc, 2))`)} AS ${d.alias}_rncnc
        , ${dialect.castToFloat(`SUM(POWER(${d.alias}_snt, 2))`)} AS ${d.alias}_rntnt
        , ${dialect.castToFloat(`SUM(POWER(${d.alias}_sdc, 2))`)} AS ${d.alias}_rdcdc
        , ${dialect.castToFloat(`SUM(POWER(${d.alias}_sdt, 2))`)} AS ${d.alias}_rdtdt
        , ${dialect.castToFloat(`SUM(${d.alias}_snc * ${d.alias}_snt)`)} AS ${d.alias}_rncnt
        , ${dialect.castToFloat(`SUM(${d.alias}_snc * ${d.alias}_sdc)`)} AS ${d.alias}_rncdc
        , ${dialect.castToFloat(`SUM(${d.alias}_snc * ${d.alias}_sdt)`)} AS ${d.alias}_rncdt
        , ${dialect.castToFloat(`SUM(${d.alias}_snt * ${d.alias}_sdc)`)} AS ${d.alias}_rntdc
        , ${dialect.castToFloat(`SUM(${d.alias}_snt * ${d.alias}_sdt)`)} AS ${d.alias}_rntdt
        , ${dialect.castToFloat(`SUM(${d.alias}_sdc * ${d.alias}_sdt)`)} AS ${d.alias}_rdcdt`,
          )
          .join("")}
      FROM __sbUnitScore
      ${dimGroupBy()}
    )
    , __sbDisplay AS (
      -- Per-variation display: observation count and raw (capped) value sums.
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
        ${ratioMetrics
          .map(
            (d) => `
        , ${dialect.castToFloat(`SUM(${d.alias}_arm_num)`)} AS ${d.alias}_sb_value
        , ${dialect.castToFloat(`SUM(${d.alias}_arm_den)`)} AS ${d.alias}_sb_denominator`,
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
          const tp = `NULLIF(est.t_periods, 0)`;
          const t2 = `NULLIF(POWER(est.t_periods, 2), 0)`;
          if (d.ratioMetric && !d.quantileMetric && !d.funnelMetric) {
            return `${id}
      , disp.${d.alias}_sb_value AS ${d.alias}_sb_value
      , disp.${d.alias}_sb_denominator AS ${d.alias}_sb_denominator
      , est.${d.alias}_numc_sum / ${tp} AS ${d.alias}_sb_nc_mean
      , est.${d.alias}_numt_sum / ${tp} AS ${d.alias}_sb_nt_mean
      , est.${d.alias}_denc_sum / ${tp} AS ${d.alias}_sb_dc_mean
      , est.${d.alias}_dent_sum / ${tp} AS ${d.alias}_sb_dt_mean
      , cov.${d.alias}_rncnc / ${t2} AS ${d.alias}_sb_nc_var
      , cov.${d.alias}_rntnt / ${t2} AS ${d.alias}_sb_nt_var
      , cov.${d.alias}_rdcdc / ${t2} AS ${d.alias}_sb_dc_var
      , cov.${d.alias}_rdtdt / ${t2} AS ${d.alias}_sb_dt_var
      , cov.${d.alias}_rncnt / ${t2} AS ${d.alias}_sb_nc_nt_cov
      , cov.${d.alias}_rncdc / ${t2} AS ${d.alias}_sb_nc_dc_cov
      , cov.${d.alias}_rncdt / ${t2} AS ${d.alias}_sb_nc_dt_cov
      , cov.${d.alias}_rntdc / ${t2} AS ${d.alias}_sb_nt_dc_cov
      , cov.${d.alias}_rntdt / ${t2} AS ${d.alias}_sb_nt_dt_cov
      , cov.${d.alias}_rdcdt / ${t2} AS ${d.alias}_sb_dc_dt_cov`;
          }
          if (d.quantileMetric || d.funnelMetric) {
            return id;
          }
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
