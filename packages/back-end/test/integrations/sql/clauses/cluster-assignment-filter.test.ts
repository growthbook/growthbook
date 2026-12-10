import {
  getConsistentClusterJoin,
  MULTIPLE_VARIATION_SENTINEL,
} from "back-end/src/integrations/sql/clauses/cluster-assignment-filter";

const squish = (sql: string): string => sql.replace(/\s+/g, " ").trim();

describe("getConsistentClusterJoin", () => {
  it("enforces per-cluster consistency with a portable, uncorrelated semi-join", () => {
    const sql = squish(
      getConsistentClusterJoin({
        sourceTable: "__experimentUnits",
        clusterIdColumn: "region_id",
        tableAlias: "u",
      }),
    );

    // Keeps a row only when its cluster agrees on a single, real variation.
    expect(sql).toBe(
      "INNER JOIN ( SELECT region_id FROM __experimentUnits " +
        "GROUP BY region_id " +
        `HAVING MIN(variation) = MAX(variation) AND MAX(variation) <> '${MULTIPLE_VARIATION_SENTINEL}' ` +
        ") __cc ON __cc.region_id = u.region_id",
    );
  });

  it("enforces consistency per (cluster, period) when partition columns are given", () => {
    const sql = squish(
      getConsistentClusterJoin({
        sourceTable: "__experimentUnits",
        clusterIdColumn: "region_id",
        tableAlias: "u",
        partitionColumns: ["period_index"],
      }),
    );

    // Keys consistency on both the cluster and the period, so a switchback
    // cluster that legitimately takes different variations across periods is
    // not dropped — only disagreement within a single period counts.
    expect(sql).toBe(
      "INNER JOIN ( SELECT region_id, period_index FROM __experimentUnits " +
        "GROUP BY region_id, period_index " +
        `HAVING MIN(variation) = MAX(variation) AND MAX(variation) <> '${MULTIPLE_VARIATION_SENTINEL}' ` +
        ") __cc ON __cc.region_id = u.region_id AND __cc.period_index = u.period_index",
    );
  });

  it("supports multiple partition columns", () => {
    const sql = squish(
      getConsistentClusterJoin({
        sourceTable: "__experimentUnits",
        clusterIdColumn: "region_id",
        tableAlias: "u",
        partitionColumns: ["period_index", "dim_country"],
      }),
    );

    expect(sql).toContain("GROUP BY region_id, period_index, dim_country");
    expect(sql).toContain("__cc.region_id = u.region_id");
    expect(sql).toContain("__cc.period_index = u.period_index");
    expect(sql).toContain("__cc.dim_country = u.dim_country");
  });

  it("respects a custom variation column and table alias", () => {
    const sql = squish(
      getConsistentClusterJoin({
        sourceTable: "units",
        clusterIdColumn: "cluster_id",
        variationColumn: "arm",
        tableAlias: "e",
      }),
    );

    expect(sql).toContain("FROM units");
    expect(sql).toContain("HAVING MIN(arm) = MAX(arm)");
    expect(sql).toContain(`AND MAX(arm) <> '${MULTIPLE_VARIATION_SENTINEL}'`);
    expect(sql).toContain("__cc.cluster_id = e.cluster_id");
  });

  it("stays portable: no correlated subquery and no tuple IN", () => {
    const sql = squish(
      getConsistentClusterJoin({
        sourceTable: "__experimentUnits",
        clusterIdColumn: "region_id",
        tableAlias: "u",
        partitionColumns: ["period_index"],
      }),
    );

    // Tuple IN is invalid on MSSQL; an IN (SELECT ...)/EXISTS here would
    // reintroduce the (potentially correlated) subquery this join exists to
    // avoid. (Note "INNER JOIN (" legitimately contains the chars "IN (".)
    expect(sql).not.toMatch(/\)\s+IN\s+\(/); // tuple IN
    expect(sql).not.toMatch(/\bIN\s+\(\s*SELECT/i);
    expect(sql).not.toContain("EXISTS");
    // The derived table must not reference the outer alias (would make it a
    // correlated subquery, which ClickHouse and others handle poorly).
    const derivedTable = sql.slice(
      sql.indexOf("( SELECT"),
      sql.indexOf(") __cc"),
    );
    expect(derivedTable).not.toContain("u.");
  });
});
