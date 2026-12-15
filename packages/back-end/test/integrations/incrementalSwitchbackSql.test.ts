import { ExposureQuery } from "shared/types/datasource";
import { DimensionInterface } from "shared/types/dimension";
import { ExperimentSnapshotSettings } from "shared/types/experiment-snapshot";
import { Dimension } from "shared/types/integrations";
import { buildUnitsQuerySettingsFromSnapshot } from "shared/util";
import BigQuery from "back-end/src/integrations/BigQuery";
import { factTableFactory } from "back-end/test/factories/FactTable.factory";
import { factMetricFactory } from "back-end/test/factories/FactMetric.factory";

// 24h periods, 1h burn-in + 1h burn-out.
const PERIOD_MS = 24 * 60 * 60 * 1000; // 86_400_000
const BURN_IN_MS = 1 * 60 * 60 * 1000; // 3_600_000
const ACTIVE_END_MS = PERIOD_MS - BURN_IN_MS; // 82_800_000

const switchbackSettings = {
  periodHours: 24,
  burnInHours: 1,
  burnOutHours: 1,
};

const baseSettings: Omit<ExperimentSnapshotSettings, "switchbackSettings"> = {
  manual: false,
  dimensions: [],
  metricSettings: [],
  goalMetrics: [],
  secondaryMetrics: [],
  guardrailMetrics: [],
  activationMetric: null,
  defaultMetricPriorSettings: {
    override: false,
    proper: false,
    mean: 0,
    stddev: 0,
  },
  regressionAdjustmentEnabled: false,
  attributionModel: "firstExposure",
  experimentId: "exp_sb",
  queryFilter: "",
  segment: "",
  skipPartialData: false,
  datasourceId: "ds_1",
  exposureQueryId: "exposure",
  startDate: new Date("2024-01-01"),
  endDate: new Date("2024-02-01"),
  variations: [
    { id: "0", weight: 0.5 },
    { id: "1", weight: 0.5 },
  ],
};

// ---------------------------------------------------------------------------
// User-level switchback (the randomization unit is the user).
// ---------------------------------------------------------------------------
describe("incremental refresh switchback - user level", () => {
  const exposureQuery: ExposureQuery = {
    id: "exposure",
    name: "Exposure",
    description: "",
    query: "SELECT user_id, timestamp, variation_id FROM exposures",
    userIdType: "user_id",
    dimensions: [],
  };
  const resolvedExposureQuery = {
    query: exposureQuery.query,
    identifierType: exposureQuery.userIdType,
  };

  const ordersFactTable = factTableFactory.build({
    id: "orders",
    name: "Orders",
    sql: "SELECT user_id, timestamp, amount FROM orders",
    userIdTypes: ["user_id"],
  });
  const factTableMap = new Map([[ordersFactTable.id, ordersFactTable]]);

  const meanMetric = factMetricFactory.build({
    id: "fact_spend",
    metricType: "mean",
    numerator: { factTableId: "orders", column: "amount", aggregation: "sum" },
    regressionAdjustmentEnabled: false,
  });

  const settings: ExperimentSnapshotSettings = {
    ...baseSettings,
    switchbackSettings: { ...switchbackSettings, randomizationUnit: "user" },
  };

  let integration: BigQuery;
  beforeEach(() => {
    // @ts-expect-error -- context not needed; the exposure list is enough.
    integration = new BigQuery("", {
      type: "bigquery",
      settings: { queries: { exposure: [exposureQuery] } },
    });
  });

  it("declares period_index on the units table", () => {
    const sql = integration.getCreateExperimentIncrementalUnitsQuery({
      settings,
      exposureQuery: resolvedExposureQuery,
      activationMetric: null,
      dimensions: [],
      factTableMap,
      unitsTableFullName: "proj.ds.units",
    });
    expect(sql).toContain("period_index");
  });

  it("buckets appended exposures into periods on the units append", () => {
    const sql = integration
      .getUpdateExperimentIncrementalUnitsQuery({
        settings,
        exposureQuery: resolvedExposureQuery,
        activationMetric: null,
        dimensions: [],
        factTableMap,
        segment: null,
        unitsTableFullName: "proj.ds.units",
        unitsTempTableFullName: "proj.ds.units_tmp",
        incrementalRefreshStartTime: new Date("2024-01-15"),
        lastMaxTimestamp: null,
      })
      .replace(/\s+/g, " ")
      .trim();

    // The period index is derived from the phase start, carried on every row,
    // and is a grouping key so one appended exposure = one (unit, period) row.
    // FLOOR yields a float, but period_index is an integer column in the units
    // table and the metric-source cache, so the stored value is cast to INT64.
    expect(sql).toMatch(
      /FLOOR\([\s\S]*\/ 86400000 \) AS INT64 \) AS period_index/,
    );
    // The event timestamp is cast to the event-timestamp type (DATETIME on
    // BigQuery) before diffing against the bare start-date literal; a raw
    // TIMESTAMP column can't be coerced against that literal in DATETIME_DIFF.
    expect(sql).toContain("DATETIME_DIFF( CAST(e.timestamp as DATETIME)");
    expect(sql).toContain(", e.period_index");
    expect(sql).toMatch(/GROUP BY[\s\S]*period_index/);
  });

  it("broadcasts an exposure-query dimension to the unit's global first exposure", () => {
    const sql = integration
      .getUpdateExperimentIncrementalUnitsQuery({
        settings,
        exposureQuery: resolvedExposureQuery,
        activationMetric: null,
        dimensions: [{ type: "experiment", id: "browser" }],
        factTableMap,
        segment: null,
        unitsTableFullName: "proj.ds.units",
        unitsTempTableFullName: "proj.ds.units_tmp",
        incrementalRefreshStartTime: new Date("2024-01-15"),
        lastMaxTimestamp: null,
      })
      .replace(/\s+/g, " ")
      .trim();

    expect(sql).toMatch(
      /FIRST_VALUE\(dim_exp_browser\) OVER \( PARTITION BY user_id ORDER BY first_exposure_timestamp ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING \) AS dim_exp_browser/,
    );
  });

  it("keys the metric-source cache by period and trims the active window", () => {
    const sql = integration
      .getInsertMetricSourceDataQuery({
        settings,
        exposureQuery: resolvedExposureQuery,
        activationMetric: null,
        factTableMap,
        factTableId: "orders",
        metricSourceTableFullName: "proj.ds.metric_source",
        unitsSourceTableFullName: "proj.ds.units",
        metrics: [meanMetric],
        lastMaxTimestamp: null,
      })
      .replace(/\s+/g, " ")
      .trim();

    // The cache is grained per (unit, period), not per (unit, calendar day):
    // a sub-day or unaligned period boundary can't be recovered from a date.
    expect(sql).toContain("period_index");
    // Metric rows attach to the period they fall in and only the active
    // (non-burn) window contributes: offset in [burnInMs, periodMs - burnOutMs).
    expect(sql).toContain(`>= ${BURN_IN_MS}`);
    expect(sql).toContain(`< ${ACTIVE_END_MS}`);
    expect(sql).not.toContain("__sb_backfill");
  });

  it("backfills a newly discovered period up to the metric watermark", () => {
    // needed in the case when a user is exposed on day 1, then has a metric event at 10 am on day 2, then has an exposure at 11 am on day 2.
    // without the backfill the metric event would be dropped because it's before the metric watermark.
    const metricWatermark = new Date("2024-01-12T00:00:00.000Z");
    const unitsWatermark = new Date("2024-01-10T00:00:00.000Z");
    const sql = integration
      .getInsertMetricSourceDataQuery({
        settings,
        exposureQuery: resolvedExposureQuery,
        activationMetric: null,
        factTableMap,
        factTableId: "orders",
        metricSourceTableFullName: "proj.ds.metric_source",
        unitsSourceTableFullName: "proj.ds.units",
        metrics: [meanMetric],
        lastMaxTimestamp: metricWatermark,
        lastMaxTimestampRaw: "2024-01-12 00:00:00.000000",
        unitsLastMaxTimestamp: unitsWatermark,
        unitsLastMaxTimestampRaw: "2024-01-10 00:00:00.000000",
        incrementalRefreshStartTime: new Date("2024-01-15T00:00:00.000Z"),
      })
      .replace(/\s+/g, " ")
      .trim();

    // Events already passed by the metric watermark are scanned again, but
    // only for periods whose first exposure is newer than the units watermark.
    // The watermark itself still comes from the forward scan.
    expect(sql).toContain("__backfillFactTable");
    expect(sql).toContain("FROM __factTable");
    expect(sql).toContain("AS max_timestamp FROM __factTable");
    expect(sql).not.toContain("AS max_timestamp FROM __metricFacts");
    expect(sql).toContain("'2024-01-09 00:00:00'");
    expect(sql).toContain("m.__sb_backfill = 0");
    expect(sql).toContain("m.timestamp <= '2024-01-12 00:00:00.000000'");
    expect(sql).toContain(
      "d.first_exposure_timestamp > '2024-01-10 00:00:00.000000'",
    );
  });

  it("counts compound component events anywhere in the active period", () => {
    const compoundMetric = factMetricFactory.build({
      id: "fact_compound",
      metricType: "compound",
      numerator: null,
      regressionAdjustmentEnabled: false,
      compoundSettings: {
        components: [
          { factTableId: "orders", rowFilters: [] },
          { factTableId: "orders", rowFilters: [] },
        ],
      },
    });
    const sql = integration
      .getInsertMetricSourceDataQuery({
        settings,
        exposureQuery: resolvedExposureQuery,
        activationMetric: null,
        factTableMap,
        factTableId: "orders",
        metricSourceTableFullName: "proj.ds.metric_source",
        unitsSourceTableFullName: "proj.ds.units",
        metrics: [compoundMetric],
        lastMaxTimestamp: null,
      })
      .replace(/\s+/g, " ")
      .trim();

    // The period join still keeps only the active window.
    expect(sql).toContain(`>= ${BURN_IN_MS}`);
    expect(sql).toContain(`< ${ACTIVE_END_MS}`);
    // Components pass through. Requiring the event to follow this period's
    // first recorded exposure would drop an earlier in-window event that the
    // full-refresh path counts.
    expect(sql).toContain("m.m0_c0 AS m0_c0");
    expect(sql).toContain("m.m0_c1 AS m0_c1");
    expect(sql).not.toContain("first_exposure_timestamp");
  });

  it("carries period_index through the statistics query and emits the switchback estimator", () => {
    const sql = integration
      .getIncrementalRefreshStatisticsQuery({
        settings,
        exposureQuery: resolvedExposureQuery,
        activationMetric: null,
        dimensionsForPrecomputation: [],
        dimensionsForAnalysis: [],
        factTableMap,
        metricSources: [
          { factTableId: "orders", tableFullName: "proj.ds.metric_source" },
        ],
        unitsSourceTableFullName: "proj.ds.units",
        metrics: [meanMetric],
        lastMaxTimestamp: null,
      })
      .replace(/\s+/g, " ")
      .trim();

    // Units carry their period, and variation-consistency is checked WITHIN a
    // (unit, period): a switchback unit legitimately flips arm each period, so a
    // whole-experiment consistency filter would drop every unit.
    expect(sql).toMatch(/__experimentUnits[\s\S]*period_index/);

    // The estimator reads the per-(unit, period) aggregate and emits the same
    // Liang-Zeger sandwich CTE chain as the full-refresh path.
    expect(sql).toContain("__userMetricAgg");
    expect(sql).toContain("__sbCell AS");
    expect(sql).toContain("__sbPeriodArm AS");
    expect(sql).toContain("__sbUnitScore AS");
    expect(sql).toContain("__sbMeat AS");

    // A mean metric emits mean outputs, and there is no sub-unit rollup.
    expect(sql).toContain("AS m0_control_mean");
    expect(sql).not.toContain("__clusterRollup");
  });
});

// ---------------------------------------------------------------------------
// Cluster (region) switchback: the region is the randomization unit and flips
// arms per period; a sub-unit (user) mean metric clusters the sandwich on the
// region.
// ---------------------------------------------------------------------------
describe("incremental refresh switchback - cluster (region) level", () => {
  const exposureQuery: ExposureQuery = {
    id: "exposure",
    name: "Cluster Exposure",
    description: "",
    query: "SELECT region_id, user_id, timestamp, variation_id FROM exposures",
    userIdType: "region_id",
    userIdTypes: ["region_id", "user_id"],
    dimensions: [],
  };
  const resolvedExposureQuery = {
    query: exposureQuery.query,
    identifierType: "region_id",
  };

  const ordersFactTable = factTableFactory.build({
    id: "orders",
    name: "Orders",
    sql: "SELECT user_id, region_id, timestamp, amount FROM orders",
    userIdTypes: ["user_id", "region_id"],
  });
  const factTableMap = new Map([[ordersFactTable.id, ordersFactTable]]);

  const meanMetric = factMetricFactory.build({
    id: "fact_cluster_spend",
    metricType: "mean",
    numerator: { factTableId: "orders", column: "amount", aggregation: "sum" },
    regressionAdjustmentEnabled: false,
  });

  const settings: ExperimentSnapshotSettings = {
    ...baseSettings,
    exposureQueryIdentifierType: "region_id",
    isClusterExperiment: true,
    clusterSubUnitIdentifier: "user_id",
    switchbackSettings: { ...switchbackSettings, randomizationUnit: "cluster" },
  } as ExperimentSnapshotSettings;

  let integration: BigQuery;
  beforeEach(() => {
    // @ts-expect-error -- context not needed; the exposure list is enough.
    integration = new BigQuery("", {
      type: "bigquery",
      settings: { queries: { exposure: [exposureQuery] } },
    });
  });

  it("marks a user mapped to more than one cluster before splitting periods", () => {
    const sql = integration
      .getUpdateExperimentIncrementalUnitsQuery({
        settings,
        exposureQuery: resolvedExposureQuery,
        activationMetric: null,
        dimensions: [],
        factTableMap,
        segment: null,
        unitsTableFullName: "proj.ds.units",
        unitsTempTableFullName: "proj.ds.units_tmp",
        incrementalRefreshStartTime: new Date("2024-01-15"),
        lastMaxTimestamp: null,
      })
      .replace(/\s+/g, " ")
      .trim();

    const clusterCte = sql.slice(
      sql.indexOf("__switchbackUnitCluster"),
      sql.indexOf("__experimentUnits"),
    );
    const periodUnits = sql.slice(sql.indexOf("__experimentUnits"));

    expect(clusterCte).toMatch(
      /COUNT\s*\(\s*DISTINCT\s+e\.region_id\s*\)\s*>\s*1/,
    );
    expect(clusterCte).toMatch(/GROUP BY e\.user_id/);
    expect(clusterCte).not.toContain("period_index");

    expect(periodUnits).toMatch(/MAX\s*\(\s*uc\.region_id\s*\)/);
    expect(periodUnits).not.toMatch(
      /COUNT\s*\(\s*DISTINCT\s+e\.region_id\s*\)/,
    );
    // Both sides of the cluster join expose user_id. The group key has to
    // name the exposures side or Presto, Trino, and Snowflake reject it.
    expect(periodUnits).toMatch(/GROUP BY\s+e\.user_id\s*,\s*e\.period_index/);
  });

  it("clusters the sandwich on the region while modeling at the sub-unit grain", () => {
    const sql = integration
      .getIncrementalRefreshStatisticsQuery({
        settings,
        exposureQuery: resolvedExposureQuery,
        activationMetric: null,
        dimensionsForPrecomputation: [],
        dimensionsForAnalysis: [],
        factTableMap,
        metricSources: [
          { factTableId: "orders", tableFullName: "proj.ds.metric_source" },
        ],
        unitsSourceTableFullName: "proj.ds.units",
        metrics: [meanMetric],
        lastMaxTimestamp: null,
      })
      .replace(/\s+/g, " ")
      .trim();

    // Sub-unit grain, so no rollup; the switchback estimator reads the per-unit
    // aggregate but the clustering key carried into the score step is region.
    expect(sql).not.toContain("__clusterRollup");
    expect(sql).toContain("__userMetricAgg");
    expect(sql).toMatch(/__experimentUnits[\s\S]*period_index/);

    const sbScoreSection = sql.substring(
      sql.indexOf("__sbUnitScore AS"),
      sql.indexOf("__sbMeat AS"),
    );
    expect(sbScoreSection).toContain("GROUP BY c.region_id");
    expect(sbScoreSection).not.toContain("GROUP BY c.user_id");

    // N0/N1 count users on the region's schedule. The schedule constant is
    // applied per user, and each present user-period keeps its own ybar/N.
    expect(sql).toContain("__sbSubUnit");
    expect(sql).toContain("AS n_units");
    expect(sql).toContain("cu.n_units, 0) *");
    const presentPeriod = sql.substring(
      sql.indexOf("__sbPresentPeriod AS"),
      sql.indexOf("__sbPresentFold AS"),
    );
    expect(presentPeriod).toContain("c.user_id AS user_id");
  });
});

// ---------------------------------------------------------------------------
// Cluster-LEVEL metric switchback: the metric is defined at the region grain
// (clusterLevelMetricIds), so sub-units collapse to one (region, period) cell.
// We count the distinct sub-units (users) behind each cell so the display can
// show a user count alongside the region count (n_clusters), summed across
// periods like the `users` count.
// ---------------------------------------------------------------------------
describe("incremental refresh switchback - cluster-level metric", () => {
  const exposureQuery: ExposureQuery = {
    id: "exposure",
    name: "Cluster Exposure",
    description: "",
    query: "SELECT region_id, user_id, timestamp, variation_id FROM exposures",
    userIdType: "region_id",
    userIdTypes: ["region_id", "user_id"],
    dimensions: [],
  };
  const resolvedExposureQuery = {
    query: exposureQuery.query,
    identifierType: "region_id",
  };

  const regionsFactTable = factTableFactory.build({
    id: "regions",
    name: "Regions",
    sql: "SELECT region_id, timestamp, revenue FROM regions",
    userIdTypes: ["region_id"],
  });
  const factTableMap = new Map([[regionsFactTable.id, regionsFactTable]]);

  const clusterLevelMetric = factMetricFactory.build({
    id: "fact_region_revenue",
    metricType: "mean",
    numerator: {
      factTableId: "regions",
      column: "revenue",
      aggregation: "sum",
    },
    regressionAdjustmentEnabled: false,
  });

  const settings: ExperimentSnapshotSettings = {
    ...baseSettings,
    exposureQueryIdentifierType: "region_id",
    isClusterExperiment: true,
    clusterSubUnitIdentifier: "user_id",
    clusterLevelMetricIds: ["fact_region_revenue"],
    switchbackSettings: { ...switchbackSettings, randomizationUnit: "cluster" },
  } as ExperimentSnapshotSettings;

  let integration: BigQuery;
  beforeEach(() => {
    // @ts-expect-error -- context not needed; the exposure list is enough.
    integration = new BigQuery("", {
      type: "bigquery",
      settings: { queries: { exposure: [exposureQuery] } },
    });
  });

  it("collapses sub-units to (region, period) and surfaces a user sub_count", () => {
    const sql = integration
      .getIncrementalRefreshStatisticsQuery({
        settings,
        exposureQuery: resolvedExposureQuery,
        activationMetric: null,
        dimensionsForPrecomputation: [],
        dimensionsForAnalysis: [],
        factTableMap,
        metricSources: [
          { factTableId: "regions", tableFullName: "proj.ds.metric_source" },
        ],
        unitsSourceTableFullName: "proj.ds.units",
        metrics: [clusterLevelMetric],
        lastMaxTimestamp: null,
      })
      .replace(/\s+/g, " ")
      .trim();

    // Cluster-level collapses sub-units to the region, grained by period.
    expect(sql).toContain("__experimentUnitsCluster");
    expect(sql).toMatch(/GROUP BY\s+u\.region_id\s*,\s*u\.period_index/);

    // Distinct sub-units (users) behind each (region, period) are counted,
    // carried into the per-cell switchback input, and summed per period arm
    // then across periods for the display count.
    expect(sql).toContain("COUNT(DISTINCT u.user_id) AS sub_count");
    expect(sql).toContain("m.sub_count AS sub_count");
    expect(sql).toContain("SUM(sub_count)");
    expect(sql).toMatch(/SUM\(pa\.arm_sub_count\)[\s\S]*?\) AS sub_count/);

    // Still a region-clustered switchback estimator, with no sub-unit rollup.
    expect(sql).toContain("__sbCell AS");
    expect(sql).not.toContain("__clusterRollup");
  });

  it("resolves a cluster-keyed timed dimension at the cluster's global first exposure", () => {
    // __experimentUnitsCluster is one row per (region, period), so its
    // first_exposure_timestamp is that period's MIN. Matching a timed region
    // dimension against it would put one region in several breakdown groups
    // when the value changes between periods.
    const regionTier: DimensionInterface = {
      id: "dim_region_tier",
      organization: "org1",
      owner: "",
      datasource: "ds1",
      userIdType: "region_id",
      name: "Region tier",
      sql: "SELECT region_id, tier AS value, changed_at AS timestamp FROM region_tiers",
      timing: "rowTimestamp",
      nullLabel: "No tier",
      dateCreated: null,
      dateUpdated: null,
    };
    const dimensions: Dimension[] = [{ type: "user", dimension: regionTier }];
    const sql = integration
      .getIncrementalRefreshStatisticsQuery({
        settings: { ...settings, dimensions },
        exposureQuery: resolvedExposureQuery,
        activationMetric: null,
        dimensionsForPrecomputation: [],
        dimensionsForAnalysis: dimensions,
        factTableMap,
        metricSources: [
          { factTableId: "regions", tableFullName: "proj.ds.metric_source" },
        ],
        unitsSourceTableFullName: "proj.ds.units",
        metrics: [clusterLevelMetric],
        lastMaxTimestamp: null,
      })
      .replace(/\s+/g, " ")
      .trim();

    const chainStart = sql.indexOf("__experimentUnitsClusterDims");
    const chain = sql.substring(chainStart, sql.indexOf("__joinedData"));
    expect(chainStart).toBeGreaterThan(-1);
    expect(chain).toMatch(
      /MIN\(u\.first_exposure_timestamp\) OVER \(\s*PARTITION BY u\.region_id\s*\) AS global_first_exposure_timestamp/,
    );
    expect(chain).toMatch(
      /__dim_unit_dim_region_tier\.timestamp <= CAST\(u\.global_first_exposure_timestamp as DATETIME\)/,
    );
    expect(chain).not.toMatch(
      /__dim_unit_dim_region_tier\.timestamp <= (?:CAST\()?u\.first_exposure_timestamp/,
    );
  });

  it("full refresh: collapses sub-units per (region, period) and surfaces a user sub_count", () => {
    const sql = integration
      .getExperimentFactMetricsQuery({
        settings,
        activationMetric: null,
        dimensions: [],
        segment: null,
        factTableMap,
        metrics: [clusterLevelMetric],
        unitsSource: "exposureQuery",
        unitsSettings: buildUnitsQuerySettingsFromSnapshot(
          settings,
          resolvedExposureQuery,
        ),
      })
      .replace(/\s+/g, " ")
      .trim();

    // The full-refresh collapse keeps the sub-unit rows so it can count the
    // distinct users behind each region, grained by period.
    expect(sql).toContain("__clusterSubUnitRows");
    expect(sql).toContain("COUNT(DISTINCT user_id) AS sub_count");
    expect(sql).toMatch(/GROUP BY\s+region_id\s*,\s*period_index/);

    // sub_count is carried into the per-cell switchback input and summed per
    // period arm, then across periods for the display count.
    expect(sql).toContain("m.sub_count AS sub_count");
    expect(sql).toContain("SUM(sub_count)");
    expect(sql).toMatch(/SUM\(pa\.arm_sub_count\)[\s\S]*?\) AS sub_count/);

    // Still a region-clustered switchback estimator, with no sub-unit rollup.
    expect(sql).toContain("__sbCell AS");
    expect(sql).not.toContain("__clusterRollup");
  });
});

// ---------------------------------------------------------------------------
// Switchback metric whose numerator and denominator live in two different fact
// tables, so the statistics query spans two sources. Each source holds one row
// per (unit, period_index), so the extra-source join MUST match on period_index
// too — joining on the id alone cross-joins each unit's periods and inflates
// the arm counts, sums and sandwich covariance.
// ---------------------------------------------------------------------------
describe("incremental refresh switchback - multi fact table ratio metric", () => {
  const exposureQuery: ExposureQuery = {
    id: "exposure",
    name: "Exposure",
    description: "",
    query: "SELECT user_id, timestamp, variation_id FROM exposures",
    userIdType: "user_id",
    dimensions: [],
  };
  const resolvedExposureQuery = {
    query: exposureQuery.query,
    identifierType: exposureQuery.userIdType,
  };

  const ordersFactTable = factTableFactory.build({
    id: "orders",
    name: "Orders",
    sql: "SELECT user_id, timestamp, amount FROM orders",
    userIdTypes: ["user_id"],
  });
  const sessionsFactTable = factTableFactory.build({
    id: "sessions",
    name: "Sessions",
    sql: "SELECT user_id, timestamp, duration FROM sessions",
    userIdTypes: ["user_id"],
  });
  const factTableMap = new Map([
    [ordersFactTable.id, ordersFactTable],
    [sessionsFactTable.id, sessionsFactTable],
  ]);

  // Numerator from `orders` (source 0), denominator from `sessions` (source 1).
  const ratioMetric = factMetricFactory.build({
    id: "fact_spend_per_session",
    metricType: "ratio",
    numerator: { factTableId: "orders", column: "amount", aggregation: "sum" },
    denominator: {
      factTableId: "sessions",
      column: "duration",
      aggregation: "sum",
    },
    regressionAdjustmentEnabled: false,
  });

  const settings: ExperimentSnapshotSettings = {
    ...baseSettings,
    switchbackSettings: { ...switchbackSettings, randomizationUnit: "user" },
  };

  let integration: BigQuery;
  beforeEach(() => {
    // @ts-expect-error -- context not needed; the exposure list is enough.
    integration = new BigQuery("", {
      type: "bigquery",
      settings: { queries: { exposure: [exposureQuery] } },
    });
  });

  it("joins the extra source on (id, period_index), not the id alone", () => {
    const sql = integration
      .getIncrementalRefreshStatisticsQuery({
        settings,
        exposureQuery: resolvedExposureQuery,
        activationMetric: null,
        dimensionsForPrecomputation: [],
        dimensionsForAnalysis: [],
        factTableMap,
        metricSources: [
          { factTableId: "orders", tableFullName: "proj.ds.orders_src" },
          { factTableId: "sessions", tableFullName: "proj.ds.sessions_src" },
        ],
        unitsSourceTableFullName: "proj.ds.units",
        metrics: [ratioMetric],
        lastMaxTimestamp: null,
      })
      .replace(/\s+/g, " ")
      .trim();

    // Sanity: the query really spans two sources and runs the switchback CTE.
    expect(sql).toContain("__userMetricAgg1");
    expect(sql).toContain("__sbCell AS");

    // The extra source's __joinedData must carry period_index so the join can
    // match on it (the regression was that only source 0 selected it).
    expect(sql).toMatch(
      /__joinedData1 AS \( SELECT[\s\S]*?, u\.period_index AS period_index/,
    );

    // The source-join in __sbCell must match on period_index. Without it, a
    // unit seen in P periods fans out to P*P rows.
    expect(sql).toMatch(
      /LEFT JOIN __userMetricAgg1 m1 ON \([\s\S]*?m1\.period_index = m\.period_index/,
    );
  });
});
