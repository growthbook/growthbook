import type { PopulationRuleFactTable } from "shared/populations";
import { getPopulationImportUnits } from "@/components/SavedGroups/populationImportUnits";

const datasource = {
  id: "ds_1",
  type: "postgres" as const,
  settings: {
    userIdTypes: [
      { userIdType: "user_id", attributes: ["id"] },
      { userIdType: "anonymous_id", attributes: [] },
    ],
  },
};
const factTable: PopulationRuleFactTable = {
  id: "ft_1",
  datasource: "ds_1",
  userIdTypes: ["user_id", "anonymous_id"],
  columns: [],
  filters: [],
};
const population = (savedFilterId?: string) => ({
  id: "pop_1",
  datasource: "ds_1",
  userIdTypes: ["user_id", "anonymous_id"],
  steps: [
    {
      source: { type: "factTable" as const, factTableId: "ft_1" },
      rowFilters: savedFilterId
        ? [{ operator: "saved_filter" as const, values: [savedFilterId] }]
        : [],
    },
  ],
});

describe("getPopulationImportUnits", () => {
  it("offers only the identifier types linked to the attribute", () => {
    expect(
      getPopulationImportUnits({
        population: population(),
        datasource,
        attributeKey: "id",
        getFactTableById: () => factTable,
      }),
    ).toEqual({ units: ["user_id"], excluded: null });
  });

  it("leaves out a Population whose Saved Filter was deleted", () => {
    // The server would refuse it, since the filter would drop out of the SQL
    expect(
      getPopulationImportUnits({
        population: population("flt_deleted"),
        datasource,
        attributeKey: "id",
        getFactTableById: () => factTable,
      }),
    ).toEqual({ units: [], excluded: "broken" });
  });

  it("leaves out a Population whose Fact Table was deleted", () => {
    expect(
      getPopulationImportUnits({
        population: population(),
        datasource,
        attributeKey: "id",
        getFactTableById: () => null,
      }),
    ).toEqual({ units: [], excluded: "broken" });
  });

  it("says when no identifier type is linked", () => {
    expect(
      getPopulationImportUnits({
        population: population(),
        datasource,
        attributeKey: "company",
        getFactTableById: () => factTable,
      }),
    ).toEqual({ units: [], excluded: "link" });
  });
});
