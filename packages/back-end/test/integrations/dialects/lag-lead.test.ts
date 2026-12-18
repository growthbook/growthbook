import type { SqlDialect } from "shared/types/sql";
import {
  baseDialect,
  postgresDialect,
  bigQueryDialect,
  snowflakeDialect,
  databricksDialect,
  redshiftDialect,
  athenaDialect,
  prestoDialect,
  clickHouseDialect,
} from "shared/dialects";

const window = "PARTITION BY u ORDER BY ts";

describe("SqlDialect.lagLead", () => {
  const standard: [string, Pick<SqlDialect, "lagLead">][] = [
    ["base", baseDialect],
    ["postgres", postgresDialect],
    ["bigquery", bigQueryDialect],
    ["snowflake", snowflakeDialect],
    ["databricks", databricksDialect],
    ["redshift", redshiftDialect],
    ["athena", athenaDialect],
    ["presto", prestoDialect],
  ];

  it.each(standard)("%s uses LAG and LEAD", (_, dialect) => {
    expect(dialect.lagLead("lag", "step", 1, window)).toBe(
      "LAG(step, 1) OVER (PARTITION BY u ORDER BY ts)",
    );
    expect(dialect.lagLead("lead", "step", 3, window)).toBe(
      "LEAD(step, 3) OVER (PARTITION BY u ORDER BY ts)",
    );
  });

  // Uppercase LAG/LEAD fail on ClickHouse before 25.10 (#7336).
  it("clickhouse uses lagInFrame/leadInFrame over the whole partition", () => {
    const frame =
      "OVER (PARTITION BY u ORDER BY ts ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)";
    expect(clickHouseDialect.lagLead("lag", "step", 1, window)).toBe(
      `lagInFrame(step, 1) ${frame}`,
    );
    expect(clickHouseDialect.lagLead("lead", "step", 2, window)).toBe(
      `leadInFrame(step, 2) ${frame}`,
    );
  });
});
