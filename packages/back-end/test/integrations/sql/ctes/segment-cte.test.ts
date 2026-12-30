import type { SegmentInterface } from "shared/types/segment";
import { postgresDialect } from "shared/dialects";
import { getSegmentCTE } from "back-end/src/integrations/sql/ctes/segment-cte";
import { factTableFactory } from "back-end/test/factories/FactTable.factory";

const factTable = factTableFactory.build({
  name: "Events\n{{cart}}",
  sql: "SELECT * FROM events WHERE day >= '{{startDate}}'",
});

const factSegment: SegmentInterface = {
  id: "seg_1",
  organization: "org",
  owner: "",
  datasource: "ds",
  userIdType: "user_id",
  name: "Shoppers\n{{cart}}",
  type: "FACT",
  factTableId: factTable.id,
  filters: [],
  dateCreated: null,
  dateUpdated: null,
};

const sqlSegment: SegmentInterface = {
  ...factSegment,
  type: "SQL",
  sql: "SELECT user_id, date FROM shoppers",
};

const buildSql = (segment: SegmentInterface, baseIdType: string, vars = true) =>
  getSegmentCTE(
    postgresDialect,
    segment,
    baseIdType,
    { user_id: "__identities0" },
    new Map([[factTable.id, factTable]]),
    vars ? { startDate: new Date("2023-01-01") } : undefined,
  );

describe("getSegmentCTE", () => {
  it.each([
    ["fact table", factSegment, "user_id"],
    ["SQL", sqlSegment, "user_id"],
    ["SQL with an identity join", sqlSegment, "anonymous_id"],
  ])("keeps the name of a %s segment on one line", (_, segment, idType) => {
    expect(buildSql(segment, idType)).toMatch(
      /^-- Segment \(Shoppers \{\{cart\}\}\)\n/,
    );
  });

  it.each([
    ["compiled", true, "2023-01-01 00:00:00"],
    ["left as a template", false, "{{startDate}}"],
  ])(
    "keeps the fact table name as written when its SQL is %s",
    (_, vars, startDate) => {
      const sql = buildSql(factSegment, "user_id", vars);
      expect(sql).toContain("-- Fact Table (Events {{cart}})\n");
      expect(sql).toContain(`day >= '${startDate}'`);
    },
  );
});
