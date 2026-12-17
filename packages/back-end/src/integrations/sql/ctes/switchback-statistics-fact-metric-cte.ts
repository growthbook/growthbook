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
    (m) => !m.ratioMetric && !m.quantileMetric && !m.funnelMetric,
  );
  const ratioMetrics = metricData.filter(
    (m) => m.ratioMetric && !m.quantileMetric && !m.funnelMetric,
  );

  type CapVariant = {
    suffix: string;
    value: (m: FactMetricData) => string;
    denominator: (m: FactMetricData) => string;
  };
  const variantsFor = (m: FactMetricData): CapVariant[] => {
    const capped: CapVariant = {
      suffix: "",
      value: (metric) => metric.capCoalesceMetric,
      denominator: (metric) => metric.capCoalesceDenominator,
    };
    if (!m.computeUncappedMetric) {
      return [capped];
    }
    return [
      capped,
      {
        suffix: "_uncapped",
        value: (metric) => metric.uncappedCoalesceMetric,
        denominator: (metric) => metric.uncappedCoalesceDenominator,
      },
    ];
  };

  const scoreKey = scoreClusterColumn ?? baseIdType;
  const subUnitCol = scoreKey !== baseIdType ? baseIdType : null;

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
  // Unlike bandits/standard experiments (one row per unit), switchbacks match on
  // (unit, period_index).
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

  const validSchedule = (prefix = "") =>
    `${prefix}n_c > 0 AND ${prefix}n_t > 0`;

  const evenOffset = (periodExpr: string, firstExpr: string) =>
    `((${periodExpr}) - (${firstExpr}) = 2 * FLOOR(((${periodExpr}) - (${firstExpr})) / 2))`;

  const dimGroupQualified = (alias: string) =>
    dimensionCols.length
      ? `GROUP BY ${dimensionCols.map((d) => `${alias}.${d.alias}`).join(", ")}`
      : "";

  // Per-row folded contribution of one arm: (cell - ybar) / N, else 0.
  // N is the fixed schedule denominator on `p`, not the observed arm count.
  const armScore = (
    cellCol: string,
    armMeanSumCol: string,
    nCol: string,
    armLit: string,
  ) =>
    dialect.ifElse(
      `(${validSchedule("p.")}) AND c.variation = ${armLit}`,
      `(c.${cellCol} - p.${armMeanSumCol} / p.${nCol}) / p.${nCol}`,
      "0",
    );

  // One arm of one metric. The imputed-zero cluster score is
  // obs - C_schedule + P_present: obs sums (y - ybar) / N over observed rows,
  // C sums ybar / N over every period that schedule assigns this arm, and P
  // adds ybar / N back once per period the cluster was observed on that arm.
  // Absent periods keep -ybar / N.
  type ScoreChannel = {
    metricAlias: string;
    suffix: string;
    score: string;
    armLit: string;
    cellCol: string;
    sumCol: string;
    nCol: "n_c" | "n_t";
  };
  const channels: ScoreChannel[] = [];
  for (const m of meanMetrics) {
    for (const v of variantsFor(m)) {
      channels.push(
        {
          metricAlias: m.alias,
          suffix: v.suffix,
          score: "sc",
          armLit: control,
          cellCol: `${m.alias}_v${v.suffix}`,
          sumCol: `${m.alias}_s_c${v.suffix}`,
          nCol: "n_c",
        },
        {
          metricAlias: m.alias,
          suffix: v.suffix,
          score: "st",
          armLit: treatment,
          cellCol: `${m.alias}_v${v.suffix}`,
          sumCol: `${m.alias}_s_t${v.suffix}`,
          nCol: "n_t",
        },
      );
    }
  }
  for (const m of ratioMetrics) {
    for (const v of variantsFor(m)) {
      channels.push(
        {
          metricAlias: m.alias,
          suffix: v.suffix,
          score: "snc",
          armLit: control,
          cellCol: `${m.alias}_vn${v.suffix}`,
          sumCol: `${m.alias}_num_c${v.suffix}`,
          nCol: "n_c",
        },
        {
          metricAlias: m.alias,
          suffix: v.suffix,
          score: "snt",
          armLit: treatment,
          cellCol: `${m.alias}_vn${v.suffix}`,
          sumCol: `${m.alias}_num_t${v.suffix}`,
          nCol: "n_t",
        },
        {
          metricAlias: m.alias,
          suffix: v.suffix,
          score: "sdc",
          armLit: control,
          cellCol: `${m.alias}_vd${v.suffix}`,
          sumCol: `${m.alias}_den_c${v.suffix}`,
          nCol: "n_c",
        },
        {
          metricAlias: m.alias,
          suffix: v.suffix,
          score: "sdt",
          armLit: treatment,
          cellCol: `${m.alias}_vd${v.suffix}`,
          sumCol: `${m.alias}_den_t${v.suffix}`,
          nCol: "n_t",
        },
      );
    }
  }
  // Suffixes of obs - C + P. _obs sums (y - ybar) / N over observed rows.
  // _c0 and _c1 are C for schedule 0 and schedule 1: ybar / N summed over the
  // periods that schedule assigns to this arm. _p adds ybar / N back once per
  // period the cluster was observed on this arm, so an absent period keeps
  // -ybar / N.
  const obsName = (ch: ScoreChannel) =>
    `${ch.metricAlias}_${ch.score}_obs${ch.suffix}`;
  const c0Name = (ch: ScoreChannel) =>
    `${ch.metricAlias}_${ch.score}_c0${ch.suffix}`;
  const c1Name = (ch: ScoreChannel) =>
    `${ch.metricAlias}_${ch.score}_c1${ch.suffix}`;
  const pName = (ch: ScoreChannel) =>
    `${ch.metricAlias}_${ch.score}_p${ch.suffix}`;
  const finalName = (ch: ScoreChannel) =>
    `${ch.metricAlias}_${ch.score}${ch.suffix}`;
  // Schedule 0 is control on even offsets and treatment on odd offsets.
  const constOnEven = (ch: ScoreChannel, schedule: 0 | 1) =>
    (ch.armLit === control && schedule === 0) ||
    (ch.armLit === treatment && schedule === 1);
  const ybarOverN = (ch: ScoreChannel, qualifier = "") => {
    const nCol = `${qualifier}${ch.nCol}`;
    const sumCol = `${qualifier}${ch.sumCol}`;
    return dialect.ifElse(
      `${nCol} > 0`,
      `(${sumCol} / ${nCol}) / ${nCol}`,
      "0",
    );
  };
  const adjusted = (ch: ScoreChannel) => {
    const scheduleConst = dialect.ifElse(
      "sch.schedule = 0",
      `COALESCE(con.${c0Name(ch)}, 0)`,
      `COALESCE(con.${c1Name(ch)}, 0)`,
    );
    // ybar/N is the per-user schedule constant. On a sub-unit cluster it is
    // multiplied by the users in the region; otherwise the row is that unit.
    const cAdjust = subUnitCol
      ? `COALESCE(cu.n_units, 0) * (${scheduleConst})`
      : scheduleConst;
    return `(COALESCE(obs.${obsName(ch)}, 0) - ${cAdjust} + COALESCE(prs.${pName(ch)}, 0))`;
  };

  const schedConstSelectItems = [
    ...dimensionCols.map((d) => `${d.alias} AS ${d.alias}`),
    ...channels.flatMap((ch) => [
      `SUM(${dialect.ifElse(
        constOnEven(ch, 0) ? "even_offset = 1" : "even_offset = 0",
        ybarOverN(ch),
        "0",
      )}) AS ${c0Name(ch)}`,
      `SUM(${dialect.ifElse(
        constOnEven(ch, 1) ? "even_offset = 1" : "even_offset = 0",
        ybarOverN(ch),
        "0",
      )}) AS ${c1Name(ch)}`,
    ]),
  ];
  const schedConstSelect =
    schedConstSelectItems.length > 0
      ? schedConstSelectItems.join("\n        , ")
      : "COUNT(*) AS _sb_one";
  const schedConstGroupBy = dimensionCols.length
    ? `\n      ${dimGroupBy()}`
    : "";

  return `
    -- Switchback estimator. Per-period arm means divide by the fixed schedule
    -- denominators N0/N1 (distinct units on each alternating schedule). The
    -- Liang-Zeger sandwich clusters on scoreKey and imputes a zero outcome for
    -- every (cluster, period) the schedule includes but the panel is missing.
    -- A row on neither arm is dropped, so it does not set the schedule.
    -- Schedule is the arm at the cluster's first scored period, normalized to
    -- the first scored period. Mean metrics emit
    -- (control_mean, treatment_mean, effect) + 3x3; ratio metrics emit each
    -- component's means and effect + the joint 4x4. Output names mirror the
    -- StrataResult{Count,Ratio} fields they feed.
    , __sbCell AS (
      SELECT
        m.variation AS variation
        , m.period_index AS period_index
        , m.${scoreKey} AS ${scoreKey}${subUnitCol ? `\n        , m.${subUnitCol} AS ${subUnitCol}` : ""}
        ${includeSubCount ? `, m.sub_count AS sub_count` : ""}
        ${dimSelect("m")}
        ${meanMetrics
          .map((m) =>
            variantsFor(m)
              .map((v) => `, ${v.value(m)} AS ${m.alias}_v${v.suffix}`)
              .join(""),
          )
          .join("")}
        ${ratioMetrics
          .map((m) =>
            variantsFor(m)
              .map(
                (v) => `
        , ${v.value(m)} AS ${m.alias}_vn${v.suffix}
        , ${v.denominator(m)} AS ${m.alias}_vd${v.suffix}`,
              )
              .join(""),
          )
          .join("")}
      FROM __userMetricAgg m
      ${sourceJoins}
      WHERE m.variation IN (${control}, ${treatment})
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
          .map((m) =>
            variantsFor(m)
              .map(
                (v) =>
                  `, ${dialect.castToFloat(`SUM(${m.alias}_v${v.suffix})`)} AS ${m.alias}_arm_sum${v.suffix}`,
              )
              .join(""),
          )
          .join("")}
        ${ratioMetrics
          .map((m) =>
            variantsFor(m)
              .map(
                (v) => `
        , ${dialect.castToFloat(`SUM(${m.alias}_vn${v.suffix})`)} AS ${m.alias}_arm_num${v.suffix}
        , ${dialect.castToFloat(`SUM(${m.alias}_vd${v.suffix})`)} AS ${m.alias}_arm_den${v.suffix}`,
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
    , __sbScoredPeriod AS (
      -- Periods where both arms are observed. Single-arm periods are not scored.
      SELECT
        period_index AS period_index
        ${dimBareSelect()}
      FROM __sbPeriodArm
      GROUP BY
        period_index
        ${dimBareGroup()}
      HAVING
        MAX(${dialect.ifElse(`variation = ${control}`, "1", "0")}) = 1
        AND MAX(${dialect.ifElse(`variation = ${treatment}`, "1", "0")}) = 1
    )
    , __sbPeriodSpan AS (
      SELECT
        MIN(period_index) AS first_period
        , ${dialect.castToFloat("COUNT(*)")} AS n_periods
        ${dimBareSelect()}
      FROM __sbScoredPeriod
      ${dimGroupBy()}
    )
    , __sbUnitRef AS (
      -- Each cluster's first scored period. Its arm there, flipped back to the
      -- global first period, is the cluster's alternating schedule.
      SELECT
        c.${scoreKey} AS ${scoreKey}
        ${dimSelect("c")}
        , MIN(c.period_index) AS ref_period
      FROM __sbCell c
      JOIN __sbScoredPeriod sc ON (
        c.period_index = sc.period_index AND ${dimJoinOn("c", "sc")}
      )
      GROUP BY
        c.${scoreKey}
        ${dimensionCols.map((d) => `, c.${d.alias}`).join("")}
    )
    , __sbUnitSchedule AS (
      -- maps a unit to schedule values of 0 or 1, depending on the arm at the unit's first scored period.
    SELECT
        r.${scoreKey} AS ${scoreKey}
        ${dimSelect("r")}
        , ${dialect.ifElse(
          evenOffset("r.ref_period", "sp.first_period"),
          dialect.ifElse(`MAX(c.variation) = ${control}`, "0", "1"),
          dialect.ifElse(`MAX(c.variation) = ${control}`, "1", "0"),
        )} AS schedule
      FROM __sbUnitRef r
      JOIN __sbCell c ON (
        c.${scoreKey} = r.${scoreKey}
        AND c.period_index = r.ref_period
        AND ${dimJoinOn("c", "r")}
      )
      JOIN __sbPeriodSpan sp ON (${dimJoinOn("r", "sp")})
      GROUP BY
        r.${scoreKey}
        , r.ref_period
        , sp.first_period
        ${dimensionCols.map((d) => `, r.${d.alias}`).join("")}
    )
    ${
      subUnitCol
        ? `, __sbSubUnit AS (
      -- One sub-unit seen in a scored period, on its cluster's schedule.
      SELECT
        c.${subUnitCol} AS ${subUnitCol}
        , c.${scoreKey} AS ${scoreKey}
        ${dimSelect("c")}
        , MAX(sch.schedule) AS schedule
      FROM __sbCell c
      JOIN __sbScoredPeriod sc ON (
        c.period_index = sc.period_index AND ${dimJoinOn("c", "sc")}
      )
      JOIN __sbUnitSchedule sch ON (
        c.${scoreKey} = sch.${scoreKey} AND ${dimJoinOn("c", "sch")}
      )
      GROUP BY
        c.${subUnitCol}
        , c.${scoreKey}
        ${dimensionCols.map((d) => `, c.${d.alias}`).join("")}
    )
    , __sbClusterUnits AS (
      SELECT
        ${scoreKey} AS ${scoreKey}
        ${dimBareSelect()}
        , ${dialect.castToFloat("COUNT(*)")} AS n_units
      FROM __sbSubUnit
      GROUP BY
        ${scoreKey}
        ${dimBareGroup()}
    )
    , __sbSchedN AS (
      -- N0 / N1: distinct sub-units whose cluster is on each schedule. The
      -- arm sum adds sub-unit rows, so the denominator counts those sub-units.
      SELECT
        ${dialect.castToFloat(
          `SUM(${dialect.ifElse("u.schedule = 0", "1", "0")})`,
        )} AS n0
        , ${dialect.castToFloat(
          `SUM(${dialect.ifElse("u.schedule = 1", "1", "0")})`,
        )} AS n1
        ${dimSelect("u")}
      FROM __sbSubUnit u
      ${dimGroupQualified("u")}
    )`
        : `, __sbSchedN AS (
      -- N0 / N1: distinct units on each alternating schedule. A missing period
      -- contributes 0 and stays in this denominator.
      SELECT
        ${dialect.castToFloat(
          `SUM(${dialect.ifElse("sch.schedule = 0", "1", "0")})`,
        )} AS n0
        , ${dialect.castToFloat(
          `SUM(${dialect.ifElse("sch.schedule = 1", "1", "0")})`,
        )} AS n1
        ${dimSelect("sch")}
      FROM __sbUnitSchedule sch
      ${dimGroupQualified("sch")}
    )`
    }
    , __sbPeriod AS (
      -- Fixed N^C_t / N^T_t by schedule parity, with observed arm sums. A missing
      -- row contributes 0 to the sum and stays in the denominator via N.
      SELECT
        piv.period_index AS period_index
        ${dimSelect("piv")}
        , sp.n_periods AS n_periods
        , ${dialect.ifElse(
          evenOffset("piv.period_index", "sp.first_period"),
          "sn.n0",
          "sn.n1",
        )} AS n_c
        , ${dialect.ifElse(
          evenOffset("piv.period_index", "sp.first_period"),
          "sn.n1",
          "sn.n0",
        )} AS n_t
        , ${dialect.ifElse(
          evenOffset("piv.period_index", "sp.first_period"),
          "1",
          "0",
        )} AS even_offset
        ${meanMetrics
          .map((m) =>
            variantsFor(m)
              .map(
                (v) => `
        , piv.${m.alias}_s_c${v.suffix} AS ${m.alias}_s_c${v.suffix}
        , piv.${m.alias}_s_t${v.suffix} AS ${m.alias}_s_t${v.suffix}`,
              )
              .join(""),
          )
          .join("")}
        ${ratioMetrics
          .map((m) =>
            variantsFor(m)
              .map(
                (v) => `
        , piv.${m.alias}_num_c${v.suffix} AS ${m.alias}_num_c${v.suffix}
        , piv.${m.alias}_num_t${v.suffix} AS ${m.alias}_num_t${v.suffix}
        , piv.${m.alias}_den_c${v.suffix} AS ${m.alias}_den_c${v.suffix}
        , piv.${m.alias}_den_t${v.suffix} AS ${m.alias}_den_t${v.suffix}`,
              )
              .join(""),
          )
          .join("")}
      FROM (
        SELECT
          period_index AS period_index
          ${dimBareSelect()}
          ${meanMetrics
            .map((m) =>
              variantsFor(m)
                .map(
                  (v) => `
          , MAX(${dialect.ifElse(`variation = ${control}`, `${m.alias}_arm_sum${v.suffix}`, "NULL")}) AS ${m.alias}_s_c${v.suffix}
          , MAX(${dialect.ifElse(`variation = ${treatment}`, `${m.alias}_arm_sum${v.suffix}`, "NULL")}) AS ${m.alias}_s_t${v.suffix}`,
                )
                .join(""),
            )
            .join("")}
          ${ratioMetrics
            .map((m) =>
              variantsFor(m)
                .map(
                  (v) => `
          , MAX(${dialect.ifElse(`variation = ${control}`, `${m.alias}_arm_num${v.suffix}`, "NULL")}) AS ${m.alias}_num_c${v.suffix}
          , MAX(${dialect.ifElse(`variation = ${treatment}`, `${m.alias}_arm_num${v.suffix}`, "NULL")}) AS ${m.alias}_num_t${v.suffix}
          , MAX(${dialect.ifElse(`variation = ${control}`, `${m.alias}_arm_den${v.suffix}`, "NULL")}) AS ${m.alias}_den_c${v.suffix}
          , MAX(${dialect.ifElse(`variation = ${treatment}`, `${m.alias}_arm_den${v.suffix}`, "NULL")}) AS ${m.alias}_den_t${v.suffix}`,
                )
                .join(""),
            )
            .join("")}
        FROM __sbPeriodArm
        GROUP BY
          period_index
          ${dimBareGroup()}
      ) piv
      JOIN __sbScoredPeriod sc ON (
        piv.period_index = sc.period_index AND ${dimJoinOn("piv", "sc")}
      )
      JOIN __sbPeriodSpan sp ON (${dimJoinOn("piv", "sp")})
      JOIN __sbSchedN sn ON (${dimJoinOn("piv", "sn")})
    )
    , __sbEstimate AS (
      -- Point estimates: sum per-period arm means over the periods where both
      -- arms are present. T = that period count.
      SELECT
        MAX(n_periods) AS n_periods
        ${dimBareSelect()}
        ${meanMetrics
          .map((m) =>
            variantsFor(m)
              .map(
                (v) => `
        , SUM(${dialect.ifElse(
          validSchedule(),
          `${m.alias}_s_c${v.suffix} / n_c`,
          "0",
        )}) AS ${m.alias}_control_sum${v.suffix}
        , SUM(${dialect.ifElse(
          validSchedule(),
          `${m.alias}_s_t${v.suffix} / n_t`,
          "0",
        )}) AS ${m.alias}_treatment_sum${v.suffix}
        , SUM(${dialect.ifElse(
          validSchedule(),
          `${m.alias}_s_t${v.suffix} / n_t - ${m.alias}_s_c${v.suffix} / n_c`,
          "0",
        )}) AS ${m.alias}_effect_sum${v.suffix}`,
              )
              .join(""),
          )
          .join("")}
        ${ratioMetrics
          .map((m) =>
            variantsFor(m)
              .map(
                (v) => `
        , SUM(${dialect.ifElse(validSchedule(), `${m.alias}_num_c${v.suffix} / n_c`, "0")}) AS ${m.alias}_numc_sum${v.suffix}
        , SUM(${dialect.ifElse(validSchedule(), `${m.alias}_num_t${v.suffix} / n_t`, "0")}) AS ${m.alias}_numt_sum${v.suffix}
        , SUM(${dialect.ifElse(validSchedule(), `${m.alias}_den_c${v.suffix} / n_c`, "0")}) AS ${m.alias}_denc_sum${v.suffix}
        , SUM(${dialect.ifElse(validSchedule(), `${m.alias}_den_t${v.suffix} / n_t`, "0")}) AS ${m.alias}_dent_sum${v.suffix}`,
              )
              .join(""),
          )
          .join("")}
      FROM __sbPeriod
      ${dimGroupBy()}
    )
    , __sbSchedConst AS (
      -- C_schedule: sum over periods of ybar / N that schedule assigns to
      -- this arm. One row per dimension; with no dimension, one ungrouped row.
      SELECT
        ${schedConstSelect}
      FROM __sbPeriod${schedConstGroupBy}
    )
    , __sbUnitScore AS (
      -- Observed folded scores, summed within the cluster. Missing (cluster, period)
      -- pairs are not in this sum; __sbClusterScore adds their imputed -ybar / N.
      SELECT
        c.${scoreKey} AS ${scoreKey}
        ${dimSelect("c")}
        ${channels
          .map(
            (ch) => `
        , SUM(${armScore(ch.cellCol, ch.sumCol, ch.nCol, ch.armLit)}) AS ${obsName(ch)}`,
          )
          .join("")}
      FROM __sbCell c
      JOIN __sbPeriod p ON (c.period_index = p.period_index AND ${dimJoinOn(
        "c",
        "p",
      )})
      GROUP BY
        c.${scoreKey}
        ${dimensionCols.map((d) => `, c.${d.alias}`).join("")}
    )
    , __sbPresentPeriod AS (
      SELECT
        c.${scoreKey} AS ${scoreKey}${
          subUnitCol ? `\n        , c.${subUnitCol} AS ${subUnitCol}` : ""
        }
        ${dimSelect("c")}
        , c.period_index AS period_index
        , MAX(c.variation) AS variation
      FROM __sbCell c
      JOIN __sbScoredPeriod sc ON (
        c.period_index = sc.period_index AND ${dimJoinOn("c", "sc")}
      )
      GROUP BY
        c.${scoreKey}${subUnitCol ? `\n        , c.${subUnitCol}` : ""}
        , c.period_index
        ${dimensionCols.map((d) => `, c.${d.alias}`).join("")}
    )
    , __sbPresentFold AS (
      -- P_present: ybar / N once per period the cluster was observed on this arm.
      SELECT
        pr.${scoreKey} AS ${scoreKey}
        ${dimSelect("pr")}
        ${channels
          .map(
            (ch) => `
        , SUM(${dialect.ifElse(
          `pr.variation = ${ch.armLit}`,
          ybarOverN(ch, "p."),
          "0",
        )}) AS ${pName(ch)}`,
          )
          .join("")}
      FROM __sbPresentPeriod pr
      JOIN __sbPeriod p ON (
        pr.period_index = p.period_index AND ${dimJoinOn("pr", "p")}
      )
      GROUP BY
        pr.${scoreKey}
        ${dimensionCols.map((d) => `, pr.${d.alias}`).join("")}
    )
    , __sbClusterScore AS (
      SELECT
        q.${scoreKey} AS ${scoreKey}
        ${dimSelect("q")}
        ${channels.map((ch) => `, q.${finalName(ch)} AS ${finalName(ch)}`).join("")}
        ${meanMetrics
          .map((m) =>
            variantsFor(m)
              .map(
                (v) => `
        , (q.${m.alias}_st${v.suffix} - q.${m.alias}_sc${v.suffix}) AS ${m.alias}_effect_score${v.suffix}`,
              )
              .join(""),
          )
          .join("")}
      FROM (
        SELECT
          sch.${scoreKey} AS ${scoreKey}
          ${dimSelect("sch")}
          ${channels.map((ch) => `, ${adjusted(ch)} AS ${finalName(ch)}`).join("")}
        FROM __sbUnitSchedule sch
        LEFT JOIN __sbUnitScore obs ON (
          sch.${scoreKey} = obs.${scoreKey} AND ${dimJoinOn("sch", "obs")}
        )
        LEFT JOIN __sbPresentFold prs ON (
          sch.${scoreKey} = prs.${scoreKey} AND ${dimJoinOn("sch", "prs")}
        )
        LEFT JOIN __sbSchedConst con ON (${dimJoinOn("sch", "con")})${
          subUnitCol
            ? `
        JOIN __sbClusterUnits cu ON (
          sch.${scoreKey} = cu.${scoreKey} AND ${dimJoinOn("sch", "cu")}
        )`
            : ""
        }
      ) q
    )
    , __sbMeat AS (
      -- Cluster-robust meat: per-cluster outer-product sums. Mean: the six
      -- distinct entries of the (sc, st, effect_score) 3x3. Ratio: the ten distinct entries
      -- of the (num_control, num_effect, den_control, den_effect) 4x4, where the
      -- per-cluster effect scores are num_effect = snt - snc, den_effect =
      -- sdt - sdc (effect_score = st - sc, applied per component).
      SELECT
        ${dialect.castToFloat("COUNT(*)")} AS n_clusters
        ${dimBareSelect()}
        ${meanMetrics
          .map((m) =>
            variantsFor(m)
              .map(
                (v) => `
        , ${dialect.castToFloat(`SUM(POWER(${m.alias}_sc${v.suffix}, 2))`)} AS ${m.alias}_vaa${v.suffix}
        , ${dialect.castToFloat(`SUM(POWER(${m.alias}_st${v.suffix}, 2))`)} AS ${m.alias}_vdd${v.suffix}
        , ${dialect.castToFloat(`SUM(POWER(${m.alias}_effect_score${v.suffix}, 2))`)} AS ${m.alias}_vbb${v.suffix}
        , ${dialect.castToFloat(`SUM(${m.alias}_sc${v.suffix} * ${m.alias}_st${v.suffix})`)} AS ${m.alias}_vad${v.suffix}
        , ${dialect.castToFloat(`SUM(${m.alias}_sc${v.suffix} * ${m.alias}_effect_score${v.suffix})`)} AS ${m.alias}_vab${v.suffix}
        , ${dialect.castToFloat(`SUM(${m.alias}_st${v.suffix} * ${m.alias}_effect_score${v.suffix})`)} AS ${m.alias}_vdb${v.suffix}`,
              )
              .join(""),
          )
          .join("")}
        ${ratioMetrics
          .map((m) =>
            variantsFor(m)
              .map(
                (v) => `
        , ${dialect.castToFloat(`SUM(POWER(${m.alias}_snc${v.suffix}, 2))`)} AS ${m.alias}_rncnc${v.suffix}
        , ${dialect.castToFloat(`SUM(POWER(${m.alias}_snt${v.suffix} - ${m.alias}_snc${v.suffix}, 2))`)} AS ${m.alias}_rnene${v.suffix}
        , ${dialect.castToFloat(`SUM(POWER(${m.alias}_sdc${v.suffix}, 2))`)} AS ${m.alias}_rdcdc${v.suffix}
        , ${dialect.castToFloat(`SUM(POWER(${m.alias}_sdt${v.suffix} - ${m.alias}_sdc${v.suffix}, 2))`)} AS ${m.alias}_rdede${v.suffix}
        , ${dialect.castToFloat(`SUM(${m.alias}_snc${v.suffix} * (${m.alias}_snt${v.suffix} - ${m.alias}_snc${v.suffix}))`)} AS ${m.alias}_rncne${v.suffix}
        , ${dialect.castToFloat(`SUM(${m.alias}_snc${v.suffix} * ${m.alias}_sdc${v.suffix})`)} AS ${m.alias}_rncdc${v.suffix}
        , ${dialect.castToFloat(`SUM(${m.alias}_snc${v.suffix} * (${m.alias}_sdt${v.suffix} - ${m.alias}_sdc${v.suffix}))`)} AS ${m.alias}_rncde${v.suffix}
        , ${dialect.castToFloat(`SUM((${m.alias}_snt${v.suffix} - ${m.alias}_snc${v.suffix}) * ${m.alias}_sdc${v.suffix})`)} AS ${m.alias}_rnedc${v.suffix}
        , ${dialect.castToFloat(`SUM((${m.alias}_snt${v.suffix} - ${m.alias}_snc${v.suffix}) * (${m.alias}_sdt${v.suffix} - ${m.alias}_sdc${v.suffix}))`)} AS ${m.alias}_rnede${v.suffix}
        , ${dialect.castToFloat(`SUM(${m.alias}_sdc${v.suffix} * (${m.alias}_sdt${v.suffix} - ${m.alias}_sdc${v.suffix}))`)} AS ${m.alias}_rdcde${v.suffix}`,
              )
              .join(""),
          )
          .join("")}
      FROM __sbClusterScore
      ${dimGroupBy()}
    )
    , __sbDisplay AS (
      -- scored_users is the both-arms subset of users. Scaled impact divides it by n_periods.
      SELECT
        pa.variation AS variation
        ${dimSelect("pa")}
        , ${dialect.castToFloat("SUM(pa.arm_n)")} AS users
        , ${dialect.castToFloat(
          `SUM(${dialect.ifElse(
            "sc.period_index IS NOT NULL",
            "pa.arm_n",
            "0",
          )})`,
        )} AS scored_users
        ${includeSubCount ? `, ${dialect.castToFloat("SUM(pa.arm_sub_count)")} AS sub_count` : ""}
        ${meanMetrics
          .map(
            (m) =>
              `, ${dialect.castToFloat(`SUM(pa.${m.alias}_arm_sum)`)} AS ${m.alias}_main_sum`,
          )
          .join("")}
        ${ratioMetrics
          .map(
            (m) => `
        , ${dialect.castToFloat(`SUM(pa.${m.alias}_arm_num)`)} AS ${m.alias}_main_sum
        , ${dialect.castToFloat(`SUM(pa.${m.alias}_arm_den)`)} AS ${m.alias}_denominator_sum`,
          )
          .join("")}
      FROM __sbPeriodArm pa
      LEFT JOIN __sbScoredPeriod sc ON (
        pa.period_index = sc.period_index${
          dimensionCols.length ? ` AND ${dimJoinOn("pa", "sc")}` : ""
        }
      )
      GROUP BY
        pa.variation
        ${dimensionCols.map((d) => `, pa.${d.alias}`).join("")}
    )
    SELECT
      disp.variation AS variation
      ${dimSelect("disp")}
      , disp.users AS users
      , disp.scored_users AS scored_users
      ${includeSubCount ? `, disp.sub_count AS sub_count` : ""}
      ${metricData
        .map((m) => {
          const id = `, ${dialect.castToString(`'${m.id}'`)} AS ${m.alias}_id`;
          const tp = `NULLIF(est.n_periods, 0)`;
          const t2 = `NULLIF(POWER(est.n_periods, 2), 0)`;
          if (m.ratioMetric && !m.quantileMetric && !m.funnelMetric) {
            const ratioEstimatorCols = (suffix: string) => `
      , est.${m.alias}_numc_sum${suffix} / ${tp} AS ${m.alias}_numerator_control_mean${suffix}
      , est.${m.alias}_numt_sum${suffix} / ${tp} AS ${m.alias}_numerator_treatment_mean${suffix}
      , (est.${m.alias}_numt_sum${suffix} - est.${m.alias}_numc_sum${suffix}) / ${tp} AS ${m.alias}_numerator_effect${suffix}
      , est.${m.alias}_denc_sum${suffix} / ${tp} AS ${m.alias}_denominator_control_mean${suffix}
      , est.${m.alias}_dent_sum${suffix} / ${tp} AS ${m.alias}_denominator_treatment_mean${suffix}
      , (est.${m.alias}_dent_sum${suffix} - est.${m.alias}_denc_sum${suffix}) / ${tp} AS ${m.alias}_denominator_effect${suffix}
      , meat.${m.alias}_rncnc${suffix} / ${t2} AS ${m.alias}_numerator_control_mean_cov${suffix}
      , meat.${m.alias}_rnene${suffix} / ${t2} AS ${m.alias}_numerator_effect_cov${suffix}
      , meat.${m.alias}_rdcdc${suffix} / ${t2} AS ${m.alias}_denominator_control_mean_cov${suffix}
      , meat.${m.alias}_rdede${suffix} / ${t2} AS ${m.alias}_denominator_effect_cov${suffix}
      , meat.${m.alias}_rncne${suffix} / ${t2} AS ${m.alias}_numerator_effect_numerator_control_mean_cov${suffix}
      , meat.${m.alias}_rncdc${suffix} / ${t2} AS ${m.alias}_numerator_control_mean_denominator_control_mean_cov${suffix}
      , meat.${m.alias}_rncde${suffix} / ${t2} AS ${m.alias}_numerator_control_mean_denominator_effect_cov${suffix}
      , meat.${m.alias}_rnedc${suffix} / ${t2} AS ${m.alias}_numerator_effect_denominator_control_mean_cov${suffix}
      , meat.${m.alias}_rnede${suffix} / ${t2} AS ${m.alias}_numerator_effect_denominator_effect_cov${suffix}
      , meat.${m.alias}_rdcde${suffix} / ${t2} AS ${m.alias}_denominator_effect_denominator_control_mean_cov${suffix}`;
            return `${id}
      , disp.${m.alias}_main_sum AS ${m.alias}_main_sum
      , disp.${m.alias}_denominator_sum AS ${m.alias}_denominator_sum
      , meat.n_clusters AS ${m.alias}_n_clusters
      , est.n_periods AS ${m.alias}_n_periods${variantsFor(m)
        .map((v) => ratioEstimatorCols(v.suffix))
        .join("")}`;
          }
          if (m.quantileMetric || m.funnelMetric) {
            return id;
          }
          const meanEstimatorCols = (suffix: string) => `
      , est.${m.alias}_control_sum${suffix} / ${tp} AS ${m.alias}_control_mean${suffix}
      , est.${m.alias}_treatment_sum${suffix} / ${tp} AS ${m.alias}_treatment_mean${suffix}
      , est.${m.alias}_effect_sum${suffix} / ${tp} AS ${m.alias}_effect${suffix}
      , meat.${m.alias}_vaa${suffix} / ${t2} AS ${m.alias}_control_mean_cov${suffix}
      , meat.${m.alias}_vdd${suffix} / ${t2} AS ${m.alias}_treatment_mean_cov${suffix}
      , meat.${m.alias}_vbb${suffix} / ${t2} AS ${m.alias}_effect_cov${suffix}
      , meat.${m.alias}_vad${suffix} / ${t2} AS ${m.alias}_control_treatment_cov${suffix}
      , meat.${m.alias}_vab${suffix} / ${t2} AS ${m.alias}_effect_control_mean_cov${suffix}
      , meat.${m.alias}_vdb${suffix} / ${t2} AS ${m.alias}_treatment_effect_cov${suffix}`;
          return `${id}
      , disp.${m.alias}_main_sum AS ${m.alias}_main_sum
      , meat.n_clusters AS ${m.alias}_n_clusters
      , est.n_periods AS ${m.alias}_n_periods${variantsFor(m)
        .map((v) => meanEstimatorCols(v.suffix))
        .join("")}`;
        })
        .join("")}
    FROM __sbDisplay disp
    LEFT JOIN __sbEstimate est ON (${dimJoinOn("disp", "est")})
    LEFT JOIN __sbMeat meat ON (${dimJoinOn("disp", "meat")})
    `;
}
