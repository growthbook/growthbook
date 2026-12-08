import {
  getConsistentClusterCondition,
  MULTIPLE_VARIATION_SENTINEL,
} from "back-end/src/integrations/sql/clauses/cluster-assignment-filter";

const squish = (sql: string): string => sql.replace(/\s+/g, " ").trim();

describe("getConsistentClusterCondition", () => {
  it("enforces per-cluster consistency with a portable correlated NOT EXISTS", () => {
    const sql = squish(
      getConsistentClusterCondition({
        sourceTable: "__experimentUnits",
        clusterIdColumn: "region_id",
        tableAlias: "u",
      }),
    );

    // Drops a row when another row in the same cluster disagrees on variation,
    // or when this row is the '__multiple__' sentinel.
    expect(sql).toBe(
      "NOT EXISTS ( SELECT 1 FROM __experimentUnits __cc " +
        "WHERE __cc.region_id = u.region_id " +
        "AND ( __cc.variation <> u.variation " +
        `OR u.variation = '${MULTIPLE_VARIATION_SENTINEL}' ) )`,
    );

    // Must stay valid on every supported warehouse: no tuple IN (invalid on
    // MSSQL) and no grouped MIN/MAX to key the filter.
    expect(sql).not.toContain("IN (");
    expect(sql).not.toContain("MIN(");
    expect(sql).not.toContain("MAX(");
  });

  it("enforces consistency per (cluster, period) when partition columns are given", () => {
    const sql = squish(
      getConsistentClusterCondition({
        sourceTable: "__experimentUnits",
        clusterIdColumn: "region_id",
        tableAlias: "u",
        partitionColumns: ["period_index"],
      }),
    );

    // Correlates on both the cluster and the period, so a switchback cluster
    // that legitimately takes different variations across periods is not
    // dropped — only disagreement within a single period counts.
    expect(sql).toBe(
      "NOT EXISTS ( SELECT 1 FROM __experimentUnits __cc " +
        "WHERE __cc.region_id = u.region_id " +
        "AND __cc.period_index = u.period_index " +
        "AND ( __cc.variation <> u.variation " +
        `OR u.variation = '${MULTIPLE_VARIATION_SENTINEL}' ) )`,
    );
  });

  it("supports multiple partition columns", () => {
    const sql = squish(
      getConsistentClusterCondition({
        sourceTable: "__experimentUnits",
        clusterIdColumn: "region_id",
        tableAlias: "u",
        partitionColumns: ["period_index", "dim_country"],
      }),
    );

    expect(sql).toContain("__cc.region_id = u.region_id");
    expect(sql).toContain("__cc.period_index = u.period_index");
    expect(sql).toContain("__cc.dim_country = u.dim_country");
  });

  it("respects a custom variation column and table alias", () => {
    const sql = squish(
      getConsistentClusterCondition({
        sourceTable: "units",
        clusterIdColumn: "cluster_id",
        variationColumn: "arm",
        tableAlias: "e",
      }),
    );

    expect(sql).toContain("FROM units __cc");
    expect(sql).toContain("__cc.cluster_id = e.cluster_id");
    expect(sql).toContain("__cc.arm <> e.arm");
    expect(sql).toContain(`e.arm = '${MULTIPLE_VARIATION_SENTINEL}'`);
  });
});
