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
    scoreClusterColumn = null,
    includeSubCount = false,
  }: {
    baseIdType: string;
    metricData: FactMetricData[];
    dimensionCols: DimensionColumnData[];
    factTablesWithIndices: { factTable: FactTableInterface; index: number }[];
    percentileTableIndices: Set<number>;
    controlVariationId: string;
    treatmentVariationId: string;
    scoreClusterColumn?: string | null;
    includeSubCount?: boolean;
  },
): string {
  const meanMetrics = metricData.filter(
    (d) => !d.ratioMetric && !d.quantileMetric && !d.funnelMetric,
  );
  const ratioMetrics = metricData.filter(
    (d) => d.ratioMetric && !d.quantileMetric && !d.funnelMetric,
  );

  type CapVariant = {
    suffix: string;
    value: (d: FactMetricData) => string;
    denominator: (d: FactMetricData) => string;
  };
  const variantsFor = (d: FactMetricData): CapVariant[] => {
    const capped: CapVariant = {
      suffix: "",
      value: (m) => m.capCoalesceMetric,
      denominator: (m) => m.capCoalesceDenominator,
    };
    if (!d.computeUncappedMetric) {
      return [capped];
    }
    return [
      capped,
      {
        suffix: "_uncapped",
        value: (m) => m.uncappedCoalesceMetric,
        denominator: (m) => m.uncappedCoalesceDenominator,
      },
    ];
  };

  const scoreKey = scoreClusterColumn ?? baseIdType;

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
  // Unlike bandits/standard experiments (one row per unit), switchback sources
  // hold one row per (unit, period_index), so the extra-source join must also
  // match on period_index — joining on baseIdType alone would fan each unit out
  // to period_count^2 rows and inflate the arm counts, sums and covariance.
  const sourceJoins = factTablesWithIndices
    .map(({ index }) => {
      const suffix = `${index === 0 ? "" : index}`;
      return `
        ${
          index === 0
            ? ""
            : `LEFT JOIN __userMetricAgg${suffix} m${suffix} ON (
          m${suffix}.${baseIdType} = m.${baseIdType}
          AND m${suffix}.period_index = m.period_index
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

  // Per-metric covariance column groups, parameterized by cap variant so the
  // uncapped sandwich reuses the exact same score/outer-product structure.
  const meanUnitScoreCols = (d: FactMetricData, suffix: string) => {
    const resC = `(c.${d.alias}_v${suffix} - p.${d.alias}_s_c${suffix} / p.n_c) / p.n_c`;
    const resT = `(c.${d.alias}_v${suffix} - p.${d.alias}_s_t${suffix} / p.n_t) / p.n_t`;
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
      dialect.ifElse(`(${valid}) AND c.variation = ${treatment}`, resT, "0"),
    );
    return `
        , SUM(${contribA}) AS ${d.alias}_a${suffix}
        , SUM(${contribD}) AS ${d.alias}_d${suffix}
        , SUM(${contribB}) AS ${d.alias}_b${suffix}`;
  };
  const ratioUnitScoreCols = (d: FactMetricData, suffix: string) => `
        , SUM(${armScore(`${d.alias}_vn${suffix}`, `${d.alias}_num_c${suffix}`, "n_c", control)}) AS ${d.alias}_snc${suffix}
        , SUM(${armScore(`${d.alias}_vn${suffix}`, `${d.alias}_num_t${suffix}`, "n_t", treatment)}) AS ${d.alias}_snt${suffix}
        , SUM(${armScore(`${d.alias}_vd${suffix}`, `${d.alias}_den_c${suffix}`, "n_c", control)}) AS ${d.alias}_sdc${suffix}
        , SUM(${armScore(`${d.alias}_vd${suffix}`, `${d.alias}_den_t${suffix}`, "n_t", treatment)}) AS ${d.alias}_sdt${suffix}`;

  return `
    -- Switchback estimator: per-period arm means averaged across the periods
    -- where both arms are present, with a Liang-Zeger (cluster-robust) sandwich
    -- covariance. One (unit, period) cell = one observation; the sandwich
    -- clusters on scoreKey (the sub-unit/user for a user switchback, or the
    -- region for a sub-unit cluster switchback). Mean
    -- metrics emit (control_mean, treatment_mean, effect) + 3x3;
    -- ratio metrics emit each component's (control_mean, treatment_mean, effect)
    -- + the joint 4x4 over (num_control, num_effect, den_control, den_effect).
    -- Output column names mirror the StrataResult{Count,Ratio} fields they feed.
    , __sbCell AS (
      SELECT
        m.variation AS variation
        , m.period_index AS period_index
        , m.${scoreKey} AS ${scoreKey}
        ${includeSubCount ? `, m.sub_count AS sub_count` : ""}
        ${dimSelect("m")}
        ${meanMetrics
          .map((d) =>
            variantsFor(d)
              .map((v) => `, ${v.value(d)} AS ${d.alias}_v${v.suffix}`)
              .join(""),
          )
          .join("")}
        ${ratioMetrics
          .map((d) =>
            variantsFor(d)
              .map(
                (v) => `
        , ${v.value(d)} AS ${d.alias}_vn${v.suffix}
        , ${v.denominator(d)} AS ${d.alias}_vd${v.suffix}`,
              )
              .join(""),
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
        ${includeSubCount ? `, ${dialect.castToFloat("SUM(sub_count)")} AS arm_sub_count` : ""}
        ${meanMetrics
          .map((d) =>
            variantsFor(d)
              .map(
                (v) =>
                  `, ${dialect.castToFloat(`SUM(${d.alias}_v${v.suffix})`)} AS ${d.alias}_arm_sum${v.suffix}`,
              )
              .join(""),
          )
          .join("")}
        ${ratioMetrics
          .map((d) =>
            variantsFor(d)
              .map(
                (v) => `
        , ${dialect.castToFloat(`SUM(${d.alias}_vn${v.suffix})`)} AS ${d.alias}_arm_num${v.suffix}
        , ${dialect.castToFloat(`SUM(${d.alias}_vd${v.suffix})`)} AS ${d.alias}_arm_den${v.suffix}`,
              )
              .join(""),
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
          .map((d) =>
            variantsFor(d)
              .map(
                (v) => `
        , MAX(${dialect.ifElse(`variation = ${control}`, `${d.alias}_arm_sum${v.suffix}`, "NULL")}) AS ${d.alias}_s_c${v.suffix}
        , MAX(${dialect.ifElse(`variation = ${treatment}`, `${d.alias}_arm_sum${v.suffix}`, "NULL")}) AS ${d.alias}_s_t${v.suffix}`,
              )
              .join(""),
          )
          .join("")}
        ${ratioMetrics
          .map((d) =>
            variantsFor(d)
              .map(
                (v) => `
        , MAX(${dialect.ifElse(`variation = ${control}`, `${d.alias}_arm_num${v.suffix}`, "NULL")}) AS ${d.alias}_num_c${v.suffix}
        , MAX(${dialect.ifElse(`variation = ${treatment}`, `${d.alias}_arm_num${v.suffix}`, "NULL")}) AS ${d.alias}_num_t${v.suffix}
        , MAX(${dialect.ifElse(`variation = ${control}`, `${d.alias}_arm_den${v.suffix}`, "NULL")}) AS ${d.alias}_den_c${v.suffix}
        , MAX(${dialect.ifElse(`variation = ${treatment}`, `${d.alias}_arm_den${v.suffix}`, "NULL")}) AS ${d.alias}_den_t${v.suffix}`,
              )
              .join(""),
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
          .map((d) =>
            variantsFor(d)
              .map(
                (v) => `
        , SUM(${dialect.ifElse(
          validPeriod(),
          `${d.alias}_s_c${v.suffix} / n_c`,
          "0",
        )}) AS ${d.alias}_control_sum${v.suffix}
        , SUM(${dialect.ifElse(
          validPeriod(),
          `${d.alias}_s_t${v.suffix} / n_t`,
          "0",
        )}) AS ${d.alias}_treatment_sum${v.suffix}
        , SUM(${dialect.ifElse(
          validPeriod(),
          `${d.alias}_s_t${v.suffix} / n_t - ${d.alias}_s_c${v.suffix} / n_c`,
          "0",
        )}) AS ${d.alias}_effect_sum${v.suffix}`,
              )
              .join(""),
          )
          .join("")}
        ${ratioMetrics
          .map((d) =>
            variantsFor(d)
              .map(
                (v) => `
        , SUM(${dialect.ifElse(validPeriod(), `${d.alias}_num_c${v.suffix} / n_c`, "0")}) AS ${d.alias}_numc_sum${v.suffix}
        , SUM(${dialect.ifElse(validPeriod(), `${d.alias}_num_t${v.suffix} / n_t`, "0")}) AS ${d.alias}_numt_sum${v.suffix}
        , SUM(${dialect.ifElse(validPeriod(), `${d.alias}_den_c${v.suffix} / n_c`, "0")}) AS ${d.alias}_denc_sum${v.suffix}
        , SUM(${dialect.ifElse(validPeriod(), `${d.alias}_den_t${v.suffix} / n_t`, "0")}) AS ${d.alias}_dent_sum${v.suffix}`,
              )
              .join(""),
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
        c.${scoreKey} AS ${scoreKey}
        ${dimSelect("c")}
        ${meanMetrics
          .map((d) =>
            variantsFor(d)
              .map((v) => meanUnitScoreCols(d, v.suffix))
              .join(""),
          )
          .join("")}
        ${ratioMetrics
          .map((d) =>
            variantsFor(d)
              .map((v) => ratioUnitScoreCols(d, v.suffix))
              .join(""),
          )
          .join("")}
      FROM __sbCell c
      JOIN __sbPeriod p ON (c.period_index = p.period_index AND ${dimJoinOn(
        "c",
        "p",
      )})
      GROUP BY
        c.${scoreKey}
        ${dimBareGroup()}
    )
    , __sbCov AS (
      -- Cluster-robust meat: per-cluster outer-product sums. Mean: the six
      -- distinct entries of the (a, d, b) 3x3. Ratio: the ten distinct entries
      -- of the (num_control, num_effect, den_control, den_effect) 4x4, where the
      -- per-cluster effect scores are num_effect = snt - snc, den_effect =
      -- sdt - sdc (the b = d - a trick applied per component).
      SELECT
        ${dialect.castToFloat("COUNT(*)")} AS n_clusters
        ${dimBareSelect()}
        ${meanMetrics
          .map((d) =>
            variantsFor(d)
              .map(
                (v) => `
        , ${dialect.castToFloat(`SUM(POWER(${d.alias}_a${v.suffix}, 2))`)} AS ${d.alias}_vaa${v.suffix}
        , ${dialect.castToFloat(`SUM(POWER(${d.alias}_d${v.suffix}, 2))`)} AS ${d.alias}_vdd${v.suffix}
        , ${dialect.castToFloat(`SUM(POWER(${d.alias}_b${v.suffix}, 2))`)} AS ${d.alias}_vbb${v.suffix}
        , ${dialect.castToFloat(`SUM(${d.alias}_a${v.suffix} * ${d.alias}_d${v.suffix})`)} AS ${d.alias}_vad${v.suffix}
        , ${dialect.castToFloat(`SUM(${d.alias}_a${v.suffix} * ${d.alias}_b${v.suffix})`)} AS ${d.alias}_vab${v.suffix}
        , ${dialect.castToFloat(`SUM(${d.alias}_d${v.suffix} * ${d.alias}_b${v.suffix})`)} AS ${d.alias}_vdb${v.suffix}`,
              )
              .join(""),
          )
          .join("")}
        ${ratioMetrics
          .map((d) =>
            variantsFor(d)
              .map(
                (v) => `
        , ${dialect.castToFloat(`SUM(POWER(${d.alias}_snc${v.suffix}, 2))`)} AS ${d.alias}_rncnc${v.suffix}
        , ${dialect.castToFloat(`SUM(POWER(${d.alias}_snt${v.suffix} - ${d.alias}_snc${v.suffix}, 2))`)} AS ${d.alias}_rnene${v.suffix}
        , ${dialect.castToFloat(`SUM(POWER(${d.alias}_sdc${v.suffix}, 2))`)} AS ${d.alias}_rdcdc${v.suffix}
        , ${dialect.castToFloat(`SUM(POWER(${d.alias}_sdt${v.suffix} - ${d.alias}_sdc${v.suffix}, 2))`)} AS ${d.alias}_rdede${v.suffix}
        , ${dialect.castToFloat(`SUM(${d.alias}_snc${v.suffix} * (${d.alias}_snt${v.suffix} - ${d.alias}_snc${v.suffix}))`)} AS ${d.alias}_rncne${v.suffix}
        , ${dialect.castToFloat(`SUM(${d.alias}_snc${v.suffix} * ${d.alias}_sdc${v.suffix})`)} AS ${d.alias}_rncdc${v.suffix}
        , ${dialect.castToFloat(`SUM(${d.alias}_snc${v.suffix} * (${d.alias}_sdt${v.suffix} - ${d.alias}_sdc${v.suffix}))`)} AS ${d.alias}_rncde${v.suffix}
        , ${dialect.castToFloat(`SUM((${d.alias}_snt${v.suffix} - ${d.alias}_snc${v.suffix}) * ${d.alias}_sdc${v.suffix})`)} AS ${d.alias}_rnedc${v.suffix}
        , ${dialect.castToFloat(`SUM((${d.alias}_snt${v.suffix} - ${d.alias}_snc${v.suffix}) * (${d.alias}_sdt${v.suffix} - ${d.alias}_sdc${v.suffix}))`)} AS ${d.alias}_rnede${v.suffix}
        , ${dialect.castToFloat(`SUM(${d.alias}_sdc${v.suffix} * (${d.alias}_sdt${v.suffix} - ${d.alias}_sdc${v.suffix}))`)} AS ${d.alias}_rdcde${v.suffix}`,
              )
              .join(""),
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
        ${includeSubCount ? `, ${dialect.castToFloat("SUM(arm_sub_count)")} AS sub_count` : ""}
        ${meanMetrics
          .map(
            (d) =>
              `, ${dialect.castToFloat(`SUM(${d.alias}_arm_sum)`)} AS ${d.alias}_main_sum`,
          )
          .join("")}
        ${ratioMetrics
          .map(
            (d) => `
        , ${dialect.castToFloat(`SUM(${d.alias}_arm_num)`)} AS ${d.alias}_main_sum
        , ${dialect.castToFloat(`SUM(${d.alias}_arm_den)`)} AS ${d.alias}_denominator_sum`,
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
      ${includeSubCount ? `, disp.sub_count AS sub_count` : ""}
      ${metricData
        .map((d) => {
          const id = `, ${dialect.castToString(`'${d.id}'`)} AS ${d.alias}_id`;
          const tp = `NULLIF(est.t_periods, 0)`;
          const t2 = `NULLIF(POWER(est.t_periods, 2), 0)`;
          if (d.ratioMetric && !d.quantileMetric && !d.funnelMetric) {
            const ratioEstimatorCols = (suffix: string) => `
      , est.${d.alias}_numc_sum${suffix} / ${tp} AS ${d.alias}_numerator_control_mean${suffix}
      , est.${d.alias}_numt_sum${suffix} / ${tp} AS ${d.alias}_numerator_treatment_mean${suffix}
      , (est.${d.alias}_numt_sum${suffix} - est.${d.alias}_numc_sum${suffix}) / ${tp} AS ${d.alias}_numerator_effect${suffix}
      , est.${d.alias}_denc_sum${suffix} / ${tp} AS ${d.alias}_denominator_control_mean${suffix}
      , est.${d.alias}_dent_sum${suffix} / ${tp} AS ${d.alias}_denominator_treatment_mean${suffix}
      , (est.${d.alias}_dent_sum${suffix} - est.${d.alias}_denc_sum${suffix}) / ${tp} AS ${d.alias}_denominator_effect${suffix}
      , cov.${d.alias}_rncnc${suffix} / ${t2} AS ${d.alias}_numerator_control_mean_cov${suffix}
      , cov.${d.alias}_rnene${suffix} / ${t2} AS ${d.alias}_numerator_effect_cov${suffix}
      , cov.${d.alias}_rdcdc${suffix} / ${t2} AS ${d.alias}_denominator_control_mean_cov${suffix}
      , cov.${d.alias}_rdede${suffix} / ${t2} AS ${d.alias}_denominator_effect_cov${suffix}
      , cov.${d.alias}_rncne${suffix} / ${t2} AS ${d.alias}_numerator_effect_numerator_control_mean_cov${suffix}
      , cov.${d.alias}_rncdc${suffix} / ${t2} AS ${d.alias}_numerator_control_mean_denominator_control_mean_cov${suffix}
      , cov.${d.alias}_rncde${suffix} / ${t2} AS ${d.alias}_numerator_control_mean_denominator_effect_cov${suffix}
      , cov.${d.alias}_rnedc${suffix} / ${t2} AS ${d.alias}_numerator_effect_denominator_control_mean_cov${suffix}
      , cov.${d.alias}_rnede${suffix} / ${t2} AS ${d.alias}_numerator_effect_denominator_effect_cov${suffix}
      , cov.${d.alias}_rdcde${suffix} / ${t2} AS ${d.alias}_denominator_effect_denominator_control_mean_cov${suffix}`;
            return `${id}
      , disp.${d.alias}_main_sum AS ${d.alias}_main_sum
      , disp.${d.alias}_denominator_sum AS ${d.alias}_denominator_sum
      , cov.n_clusters AS ${d.alias}_n_clusters${variantsFor(d)
        .map((v) => ratioEstimatorCols(v.suffix))
        .join("")}`;
          }
          if (d.quantileMetric || d.funnelMetric) {
            return id;
          }
          const meanEstimatorCols = (suffix: string) => `
      , est.${d.alias}_control_sum${suffix} / ${tp} AS ${d.alias}_control_mean${suffix}
      , est.${d.alias}_treatment_sum${suffix} / ${tp} AS ${d.alias}_treatment_mean${suffix}
      , est.${d.alias}_effect_sum${suffix} / ${tp} AS ${d.alias}_effect${suffix}
      , cov.${d.alias}_vaa${suffix} / ${t2} AS ${d.alias}_control_mean_cov${suffix}
      , cov.${d.alias}_vdd${suffix} / ${t2} AS ${d.alias}_treatment_mean_cov${suffix}
      , cov.${d.alias}_vbb${suffix} / ${t2} AS ${d.alias}_effect_cov${suffix}
      , cov.${d.alias}_vad${suffix} / ${t2} AS ${d.alias}_control_treatment_cov${suffix}
      , cov.${d.alias}_vab${suffix} / ${t2} AS ${d.alias}_effect_control_mean_cov${suffix}
      , cov.${d.alias}_vdb${suffix} / ${t2} AS ${d.alias}_treatment_effect_cov${suffix}`;
          return `${id}
      , disp.${d.alias}_main_sum AS ${d.alias}_main_sum
      , cov.n_clusters AS ${d.alias}_n_clusters${variantsFor(d)
        .map((v) => meanEstimatorCols(v.suffix))
        .join("")}`;
        })
        .join("")}
    FROM __sbDisplay disp
    LEFT JOIN __sbEstimate est ON (${dimJoinOn("disp", "est")})
    LEFT JOIN __sbCov cov ON (${dimJoinOn("disp", "cov")})
    `;
}
