import { ExposureQuery } from "shared/types/datasource";
import { ExperimentSnapshotSettings } from "shared/types/experiment-snapshot";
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
    expect(sql).toContain("__sbCov AS");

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
      sql.indexOf("__sbCov AS"),
    );
    expect(sbScoreSection).toContain("GROUP BY c.region_id");
    expect(sbScoreSection).not.toContain("GROUP BY c.user_id");
  });
});
