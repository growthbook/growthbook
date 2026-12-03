import type { DataSourceInterface } from "shared/types/datasource";
import type {
  ExperimentUnitsQueryParams,
  ExperimentUnitsQuerySettings,
} from "shared/types/integrations";
import { clickHouseDialect, postgresDialect } from "shared/dialects";
import { getExperimentUnitsQuery } from "back-end/src/integrations/sql/queries/experiment-units-query";

const datasource = {
  settings: {},
} as unknown as DataSourceInterface;

const cbExposureQuery = {
  query:
    "SELECT user_id, timestamp, experiment_id, variation_id, leaf_id, bandit_version, variation_weights FROM cb_assignments",
  identifierType: "user_id",
};

function makeUnitsSettings(
  overrides: Partial<ExperimentUnitsQuerySettings> = {},
): ExperimentUnitsQuerySettings {
  return {
    experimentId: "exp_1",
    exposureQuery: cbExposureQuery,
    startDate: new Date("2025-01-01T00:00:00.000Z"),
    endDate: new Date("2025-02-01T00:00:00.000Z"),
    attributionModel: "firstExposure",
    queryFilter: "",
    variations: [
      { id: "var_control", weight: 0.5 },
      { id: "var_treatment", weight: 0.5 },
    ],
    metricSettings: [],
    ...overrides,
  } as unknown as ExperimentUnitsQuerySettings;
}

function makeParams(
  unitsSettings: ExperimentUnitsQuerySettings,
): ExperimentUnitsQueryParams {
  return {
    unitsSettings,
    activationMetric: null,
    factTableMap: new Map(),
    dimensions: [],
    segment: null,
    includeIdJoins: true,
  };
}

function compact(sql: string): string {
  return sql.replace(/\s+/g, "");
}

describe("getExperimentUnitsQuery contextual bandit first-exposure attribution", () => {
  it("attributes each user to their first exposure (one unit per user, no version splitting)", () => {
    const sql = getExperimentUnitsQuery(
      postgresDialect,
      datasource,
      makeParams(
        makeUnitsSettings({
          banditSettings: {
            contextualBandit: true,
          },
        } as unknown as Partial<ExperimentUnitsQuerySettings>),
      ),
    );
    const c = compact(sql);

    // Each user collapses to their earliest exposure's variation.
    expect(c).toContain("SUBSTRING(MIN(CONCAT(");

    // Units are one-per-user: never split by (user, bandit_version) and never
    // bucketed as __multiple__.
    expect(c).not.toContain("e.bandit_versionASbandit_version");
    expect(c).not.toContain("GROUPBYe.user_id,e.bandit_version");
    expect(c).not.toContain("'__multiple__'");
    expect(c).not.toContain("count(distincte.variation)>1");
  });

  it("uses the global multiple-exposure rule for standard experiments", () => {
    const sql = getExperimentUnitsQuery(
      postgresDialect,
      datasource,
      makeParams(makeUnitsSettings()),
    );
    const c = compact(sql);

    expect(c).toContain("count(distincte.variation)>1");
    expect(c).toContain("'__multiple__'");
    expect(c).not.toContain("SUBSTRING(MIN(CONCAT(");
    expect(c).not.toContain("e.bandit_versionASbandit_version");
  });

  it("uses first-exposure attribution even when the assignment query omits bandit_version", () => {
    const sql = getExperimentUnitsQuery(
      postgresDialect,
      datasource,
      makeParams(
        makeUnitsSettings({
          exposureQuery: {
            query:
              "SELECT user_id, timestamp, experiment_id, variation_id FROM cb_assignments",
            identifierType: "user_id",
          },
          banditSettings: {
            contextualBandit: true,
          },
        } as unknown as Partial<ExperimentUnitsQuerySettings>),
      ),
    );
    const c = compact(sql);

    // Contextual bandits always attribute to the first exposure, so we never
    // flag __multiple__ regardless of whether bandit_version is present.
    expect(c).toContain("SUBSTRING(MIN(CONCAT(");
    expect(c).not.toContain("'__multiple__'");
    expect(c).not.toContain("count(distincte.variation)>1");
  });

  it("captures the first-exposure bandit_version per unit when period weighting is on", () => {
    const sql = getExperimentUnitsQuery(
      postgresDialect,
      datasource,
      makeParams(
        makeUnitsSettings({
          exposureQuery: {
            query:
              "SELECT user_id, timestamp, experiment_id, variation_id, country, bandit_version FROM cb_assignments",
            identifierType: "user_id",
          },
          banditSettings: {
            contextualBandit: true,
            targetingAttributeColumns: ["country"],
            periodWeighting: true,
          },
        } as unknown as Partial<ExperimentUnitsQuerySettings>),
      ),
    );
    const c = compact(sql);

    // The per-unit bandit_version column is selected and carried to the unit grain.
    expect(c).toContain("e.bandit_version");
    expect(c).toContain("__cb_bandit_version");
    expect(c).toContain("u.__cb_bandit_version");
  });

  it("does not capture bandit_version when period weighting is off", () => {
    const sql = getExperimentUnitsQuery(
      postgresDialect,
      datasource,
      makeParams(
        makeUnitsSettings({
          exposureQuery: {
            query:
              "SELECT user_id, timestamp, experiment_id, variation_id, country, bandit_version FROM cb_assignments",
            identifierType: "user_id",
          },
          banditSettings: {
            contextualBandit: true,
            targetingAttributeColumns: ["country"],
          },
        } as unknown as Partial<ExperimentUnitsQuerySettings>),
      ),
    );
    const c = compact(sql);

    expect(c).not.toContain("__cb_bandit_version");
  });
});

describe("getExperimentUnitsQuery contextual bandit per-exposure (eachExposure) units", () => {
  it("gives every assignment row its own unit via a query-generated row key", () => {
    const sql = getExperimentUnitsQuery(
      postgresDialect,
      datasource,
      makeParams(
        makeUnitsSettings({
          perExposure: true,
          banditSettings: {
            contextualBandit: true,
          },
        } as unknown as Partial<ExperimentUnitsQuerySettings>),
      ),
    );
    const c = compact(sql);

    // Each raw assignment row gets a unique per-user key, so two assignments
    // sharing a timestamp stay separate units instead of merging.
    expect(c).toContain(
      "ROW_NUMBER()OVER(PARTITIONBYe.user_idORDERBYe.timestamp,e.variation)ASexposure_row",
    );
    // The units GROUP BY keys on that row key, not the raw timestamp.
    expect(c).toContain(",e.exposure_row)");
    expect(c).not.toContain(",e.timestamp)");
  });

  it("shares the next distinct exposure start across same-timestamp rows", () => {
    const sql = getExperimentUnitsQuery(
      postgresDialect,
      datasource,
      makeParams(
        makeUnitsSettings({
          perExposure: true,
          banditSettings: {
            contextualBandit: true,
          },
        } as unknown as Partial<ExperimentUnitsQuerySettings>),
      ),
    );
    const c = compact(sql);

    // next_unit_start comes from LEAD over the DISTINCT (user, timestamp) set,
    // so tied rows read the same next-distinct start and share one window.
    expect(c).toContain(
      "SELECTDISTINCTuser_id,timestampFROM__experimentExposures",
    );
    expect(c).toContain(
      "LEAD(timestamp)OVER(PARTITIONBYuser_idORDERBYtimestamp)ASnext_unit_start",
    );
    // Each per-row unit reads that shared value and carries it as next_unit_start.
    expect(c).toContain("MIN(e.next_distinct_start)ASnext_unit_start");
  });

  it("makes next_unit_start NULL on the last exposure for ClickHouse (not epoch)", () => {
    const sql = getExperimentUnitsQuery(
      clickHouseDialect,
      datasource,
      makeParams(
        makeUnitsSettings({
          perExposure: true,
          banditSettings: {
            contextualBandit: true,
          },
        } as unknown as Partial<ExperimentUnitsQuerySettings>),
      ),
    );
    const c = compact(sql);

    // Plain LEAD over a non-Nullable DateTime returns epoch past the end of the
    // partition on ClickHouse, which would strip all metric events from each
    // user's last exposure. leadInFrame(toNullable(...)) over a full-partition
    // frame keeps the last row genuinely NULL so it reads as "no upper bound".
    expect(c).toContain(
      "leadInFrame(toNullable(timestamp))OVER(PARTITIONBYuser_idORDERBYtimestampROWSBETWEENUNBOUNDEDPRECEDINGANDUNBOUNDEDFOLLOWING)ASnext_unit_start",
    );
    expect(c).not.toContain("LEAD(timestamp)OVER");
  });

  it("does not generate a row key or emit next_unit_start under first exposure (default)", () => {
    const sql = getExperimentUnitsQuery(
      postgresDialect,
      datasource,
      makeParams(
        makeUnitsSettings({
          banditSettings: {
            contextualBandit: true,
          },
        } as unknown as Partial<ExperimentUnitsQuerySettings>),
      ),
    );
    const c = compact(sql);

    expect(c).not.toContain("exposure_row");
    expect(c).not.toContain("next_unit_start");
    expect(c).not.toContain("__experimentExposuresKeyed");
  });
});
