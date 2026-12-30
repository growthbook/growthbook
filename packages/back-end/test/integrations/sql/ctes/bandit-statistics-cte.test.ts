import {
  bigQueryDialect,
  postgresDialect,
  snowflakeDialect,
} from "shared/dialects";
import { getBanditStatisticsCTE } from "back-end/src/integrations/sql/ctes/bandit-statistics-cte";

describe("getBanditStatisticsCTE", () => {
  it.each([
    ["Postgres", postgresDialect, String.raw`'it''s\met'`],
    ["BigQuery", bigQueryDialect, String.raw`'it\'s\\met'`],
    ["Snowflake", snowflakeDialect, String.raw`'it''s\\met'`],
  ])("quotes a metric id from config.yml on %s", (_, dialect, literal) => {
    const sql = getBanditStatisticsCTE(dialect, {
      baseIdType: "user_id",
      metricData: [
        {
          alias: "",
          id: String.raw`it's\met`,
          ratioMetric: false,
          regressionAdjusted: false,
          isUpperPercentileCapped: false,
          isLowerPercentileCapped: false,
          capCoalesceMetric: "m.value",
          capCoalesceDenominator: "",
          capCoalesceCovariate: "",
          numeratorSourceIndex: 0,
          denominatorSourceIndex: 0,
        },
      ],
      dimensionCols: [],
      hasRegressionAdjustment: false,
    });
    expect(sql).toContain(`${dialect.castToString(literal)} as id`);
  });
});
