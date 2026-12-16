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

describe("getExperimentUnitsQuery contextual bandit per-exposure units", () => {
  const perExposureSettings = (
    exposureAttribution?: ExperimentUnitsQuerySettings["exposureAttribution"],
  ) =>
    makeParams(
      makeUnitsSettings({
        perExposure: true,
        exposureAttribution,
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
    );

  it("makes one unit per distinct exposure row", () => {
    const c = compact(
      getExperimentUnitsQuery(
        postgresDialect,
        datasource,
        perExposureSettings(),
      ),
    );

    // Identical rows merge. Rows that differ in variation, attribute or bandit
    // version stay separate exposures.
    expect(c).toContain(
      "GROUPBYe.user_id,e.timestamp,e.variation,e.country,e.bandit_version)",
    );
  });

  it("gives exposures that share a timestamp the same next start", () => {
    const c = compact(
      getExperimentUnitsQuery(
        postgresDialect,
        datasource,
        perExposureSettings(),
      ),
    );

    expect(c).toContain(
      "LEAD(timestamp)OVER(PARTITIONBYuser_idORDERBYtimestamp)ASnext_unit_startFROM(SELECTDISTINCTuser_id,timestampFROM__experimentExposures)",
    );
    expect(c).toContain(
      "JOIN__distinctExposureStartsesON(es.user_id=e.user_idANDes.timestamp=e.timestamp)",
    );
    expect(c).toContain("MIN(es.next_unit_start)ASnext_unit_start");
  });

  it("does not compute the next start when every exposure in the window is credited", () => {
    const c = compact(
      getExperimentUnitsQuery(
        postgresDialect,
        datasource,
        perExposureSettings("allPreceding"),
      ),
    );

    expect(c).not.toContain("next_unit_start");
    expect(c).not.toContain("__distinctExposureStarts");
    expect(c).toContain(
      "GROUPBYe.user_id,e.timestamp,e.variation,e.country,e.bandit_version)",
    );
  });

  it("makes next_unit_start NULL on the last exposure for ClickHouse (not epoch)", () => {
    const c = compact(
      getExperimentUnitsQuery(
        clickHouseDialect,
        datasource,
        perExposureSettings(),
      ),
    );

    // Plain LEAD over a non-Nullable DateTime returns epoch past the end of the
    // partition on ClickHouse, which would strip all metric events from each
    // user's last exposure.
    expect(c).toContain(
      "leadInFrame(toNullable(timestamp))OVER(PARTITIONBYuser_idORDERBYtimestampROWSBETWEENUNBOUNDEDPRECEDINGANDUNBOUNDEDFOLLOWING)ASnext_unit_start",
    );
    expect(c).not.toContain("LEAD(timestamp)OVER");
  });

  it("groups by identifier alone under first exposure (default)", () => {
    const c = compact(
      getExperimentUnitsQuery(
        postgresDialect,
        datasource,
        makeParams(
          makeUnitsSettings({
            banditSettings: {
              contextualBandit: true,
            },
          } as unknown as Partial<ExperimentUnitsQuerySettings>),
        ),
      ),
    );

    expect(c).not.toContain("next_unit_start");
    expect(c).toContain("GROUPBYe.user_id)");
  });
});
