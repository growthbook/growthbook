import { DataSourceInterface } from "shared/types/datasource";
import { DimensionInterface } from "shared/types/dimension";
import { ExperimentInterface } from "shared/validators";
import {
  assertExperimentPrecomputedUnitDimensionIdsAreValid,
  datasourceHasWritableEphemeralPipeline,
  getEligiblePrecomputedUnitDimensionIds,
  getRequestedPrecomputedUnitDimensionIds,
  planSnapshotDimensions,
} from "back-end/src/services/dimensions";
import { getSourceIntegrationObject } from "back-end/src/services/datasource";
import { orgHasPremiumFeature } from "back-end/src/enterprise";
import {
  findDimensionsByIds,
  findDimensionsByOrganization,
} from "back-end/src/models/DimensionModel";
import { getExposureQuery } from "back-end/src/integrations/sql/queries/exposure-query";

jest.mock("back-end/src/services/datasource", () => ({
  getSourceIntegrationObject: jest.fn(),
}));

jest.mock("back-end/src/enterprise", () => ({
  orgHasPremiumFeature: jest.fn(),
}));

jest.mock("back-end/src/models/DimensionModel", () => ({
  findDimensionsByIds: jest.fn(),
  findDimensionsByOrganization: jest.fn(),
}));

jest.mock("back-end/src/integrations/sql/queries/exposure-query", () => ({
  getExposureQuery: jest.fn(),
}));

function makeDatasource(
  pipelineSettings: Record<string, unknown> | undefined,
): DataSourceInterface {
  return {
    id: "ds_1",
    settings: { pipelineSettings },
  } as unknown as DataSourceInterface;
}

function makeDimension(
  overrides: Partial<DimensionInterface> = {},
): DimensionInterface {
  return {
    id: "dim_country",
    datasource: "ds_1",
    userIdType: "user_id",
    name: "Country",
    sql: "",
    organization: "org_1",
    dateCreated: new Date(),
    dateUpdated: new Date(),
    ...overrides,
  } as DimensionInterface;
}

const writableEphemeralPipeline = {
  allowWriting: true,
  mode: "ephemeral",
  writeDataset: "gb",
};

const context = {
  org: { id: "org_1" },
  permissions: { canReadMultiProjectResource: () => true },
} as never;

function mockPipelineEligible() {
  (getSourceIntegrationObject as jest.Mock).mockReturnValue({
    getSourceProperties: () => ({ supportsWritingTables: true }),
  });
  (orgHasPremiumFeature as jest.Mock).mockReturnValue(true);
}

describe("datasourceHasWritableEphemeralPipeline", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getSourceIntegrationObject as jest.Mock).mockReturnValue({
      getSourceProperties: () => ({ supportsWritingTables: true }),
    });
    (orgHasPremiumFeature as jest.Mock).mockReturnValue(true);
  });

  it("returns true when every condition holds", () => {
    expect(
      datasourceHasWritableEphemeralPipeline({
        context,
        datasource: makeDatasource({
          allowWriting: true,
          mode: "ephemeral",
          writeDataset: "gb",
        }),
      }),
    ).toBe(true);
  });

  it("returns false when the integration cannot write tables", () => {
    (getSourceIntegrationObject as jest.Mock).mockReturnValue({
      getSourceProperties: () => ({ supportsWritingTables: false }),
    });
    expect(
      datasourceHasWritableEphemeralPipeline({
        context,
        datasource: makeDatasource({
          allowWriting: true,
          mode: "ephemeral",
          writeDataset: "gb",
        }),
      }),
    ).toBe(false);
  });

  it("returns false for incremental pipeline mode", () => {
    expect(
      datasourceHasWritableEphemeralPipeline({
        context,
        datasource: makeDatasource({
          allowWriting: true,
          mode: "incremental",
          writeDataset: "gb",
        }),
      }),
    ).toBe(false);
  });

  it("returns false when writing is disabled or writeDataset is missing", () => {
    expect(
      datasourceHasWritableEphemeralPipeline({
        context,
        datasource: makeDatasource({
          allowWriting: false,
          mode: "ephemeral",
          writeDataset: "gb",
        }),
      }),
    ).toBe(false);
    expect(
      datasourceHasWritableEphemeralPipeline({
        context,
        datasource: makeDatasource({
          allowWriting: true,
          mode: "ephemeral",
          writeDataset: "",
        }),
      }),
    ).toBe(false);
  });

  it("returns false without the pipeline-mode premium feature", () => {
    (orgHasPremiumFeature as jest.Mock).mockReturnValue(false);
    expect(
      datasourceHasWritableEphemeralPipeline({
        context,
        datasource: makeDatasource({
          allowWriting: true,
          mode: "ephemeral",
          writeDataset: "gb",
        }),
      }),
    ).toBe(false);
  });

  it("returns false when pipelineSettings is undefined", () => {
    expect(
      datasourceHasWritableEphemeralPipeline({
        context,
        datasource: makeDatasource(undefined),
      }),
    ).toBe(false);
  });
});

describe("getEligiblePrecomputedUnitDimensionIds", () => {
  const experiment = {
    id: "exp_1",
    exposureQueryId: "exposure",
  } as ExperimentInterface;

  beforeEach(() => {
    jest.clearAllMocks();
    mockPipelineEligible();
    (getExposureQuery as jest.Mock).mockReturnValue({ userIdType: "user_id" });
  });

  it("ignores requested dimensions when the datasource lacks a writable ephemeral pipeline", async () => {
    await expect(
      getEligiblePrecomputedUnitDimensionIds({
        context,
        experiment,
        datasource: makeDatasource({
          allowWriting: false,
          mode: "ephemeral",
          writeDataset: "gb",
        }),
        dimensionIds: ["dim_country"],
      }),
    ).resolves.toEqual([]);
  });

  it("throws if a saved config has more than three requested dimensions", async () => {
    await expect(
      getEligiblePrecomputedUnitDimensionIds({
        context,
        experiment,
        datasource: makeDatasource(writableEphemeralPipeline),
        dimensionIds: ["dim_1", "dim_2", "dim_3", "dim_4"],
      }),
    ).rejects.toThrow("A maximum of 3 precomputed unit dimensions are allowed");
  });

  it("returns ids whose datasource and userIdType match, dropping the rest", async () => {
    (findDimensionsByIds as jest.Mock).mockResolvedValue([
      makeDimension({ id: "dim_country" }),
      makeDimension({ id: "dim_wrong_ds", datasource: "ds_other" }),
      makeDimension({ id: "dim_wrong_idtype", userIdType: "anonymous_id" }),
    ]);

    await expect(
      getEligiblePrecomputedUnitDimensionIds({
        context,
        experiment,
        datasource: makeDatasource(writableEphemeralPipeline),
        dimensionIds: ["dim_country", "dim_wrong_ds", "dim_wrong_idtype"],
      }),
    ).resolves.toEqual(["dim_country"]);
  });

  it("matches dimensions against the experiment's selected identifier type", async () => {
    (findDimensionsByIds as jest.Mock).mockResolvedValue([
      makeDimension({ id: "dim_user" }),
      makeDimension({ id: "dim_anonymous", userIdType: "anonymous_id" }),
    ]);

    await expect(
      getEligiblePrecomputedUnitDimensionIds({
        context,
        experiment: {
          ...experiment,
          exposureQueryIdentifierType: "anonymous_id",
        },
        datasource: makeDatasource(writableEphemeralPipeline),
        dimensionIds: ["dim_user", "dim_anonymous"],
      }),
    ).resolves.toEqual(["dim_anonymous"]);
  });

  it("returns empty when the exposure query lookup throws", async () => {
    (findDimensionsByIds as jest.Mock).mockResolvedValue([
      makeDimension({ id: "dim_country" }),
    ]);
    (getExposureQuery as jest.Mock).mockImplementation(() => {
      throw new Error("Unknown experiment assignment table - exposure");
    });

    await expect(
      getEligiblePrecomputedUnitDimensionIds({
        context,
        experiment,
        datasource: makeDatasource(writableEphemeralPipeline),
        dimensionIds: ["dim_country"],
      }),
    ).resolves.toEqual([]);
  });
});

describe("planSnapshotDimensions", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPipelineEligible();
    (getExposureQuery as jest.Mock).mockReturnValue({ userIdType: "user_id" });
    (findDimensionsByIds as jest.Mock).mockResolvedValue([
      makeDimension({ id: "dim_country" }),
    ]);
  });

  it.each([
    { expected: ["dim_country"] },
    { snapshotType: "exploratory" as const, expected: [] },
    { dimension: "exp:browser", expected: [] },
    { experimentType: "multi-armed-bandit" as const, expected: [] },
  ])(
    "computes standalone dimensions only inside the Overall Results of a standard experiment: %o",
    async ({
      snapshotType = "standard",
      dimension = null,
      experimentType = "standard",
      expected,
    }) => {
      const planned = await planSnapshotDimensions({
        context,
        experiment: {
          id: "exp_1",
          type: experimentType,
          exposureQueryId: "exposure",
          precomputedUnitDimensionIds: ["dim_country"],
          variations: [{ name: "Control" }, { name: "Treatment" }],
          phases: [{}],
        } as unknown as ExperimentInterface,
        datasource: makeDatasource(writableEphemeralPipeline),
        runnerKind: "results",
        snapshotType,
        dimension,
        unitsTableDimensions: null,
      });
      expect(planned.precomputedUnitDimensionIds).toEqual(expected);
    },
  );
});

describe("assertExperimentPrecomputedUnitDimensionIdsAreValid", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPipelineEligible();
    (getExposureQuery as jest.Mock).mockReturnValue({ userIdType: "user_id" });
    (findDimensionsByIds as jest.Mock).mockResolvedValue([]);
  });

  it("throws when saving dimensions the datasource cannot honor", async () => {
    await expect(
      assertExperimentPrecomputedUnitDimensionIdsAreValid({
        context,
        datasource: makeDatasource({
          allowWriting: false,
          mode: "ephemeral",
          writeDataset: "gb",
        }),
        exposureQueryId: "exposure",
        dimensionIds: ["dim_country"],
      }),
    ).rejects.toThrow(
      "Precomputed unit dimensions require a datasource with ephemeral Pipeline Mode enabled",
    );
  });

  it("throws when no datasource is provided", async () => {
    await expect(
      assertExperimentPrecomputedUnitDimensionIdsAreValid({
        context,
        datasource: null,
        exposureQueryId: "exposure",
        dimensionIds: ["dim_country"],
      }),
    ).rejects.toThrow(
      "precomputedUnitDimensionIds requires the experiment to have a datasource",
    );
  });

  it("throws on more than three dimensions", async () => {
    await expect(
      assertExperimentPrecomputedUnitDimensionIdsAreValid({
        context,
        datasource: makeDatasource(writableEphemeralPipeline),
        exposureQueryId: "exposure",
        dimensionIds: ["dim_1", "dim_2", "dim_3", "dim_4"],
      }),
    ).rejects.toThrow("A maximum of 3 precomputed unit dimensions are allowed");
  });

  it("throws when a requested dimension id does not exist", async () => {
    (findDimensionsByIds as jest.Mock).mockResolvedValue([]);
    await expect(
      assertExperimentPrecomputedUnitDimensionIdsAreValid({
        context,
        datasource: makeDatasource(writableEphemeralPipeline),
        exposureQueryId: "exposure",
        dimensionIds: ["dim_missing"],
      }),
    ).rejects.toThrow("Unknown precomputedUnitDimensionIds: dim_missing");
  });

  it("throws when the experiment has no valid exposure query", async () => {
    (findDimensionsByIds as jest.Mock).mockResolvedValue([
      makeDimension({ id: "dim_country" }),
    ]);
    (getExposureQuery as jest.Mock).mockImplementation(() => {
      throw new Error("Unknown experiment assignment table - exposure");
    });

    await expect(
      assertExperimentPrecomputedUnitDimensionIdsAreValid({
        context,
        datasource: makeDatasource(writableEphemeralPipeline),
        exposureQueryId: "exposure",
        dimensionIds: ["dim_country"],
      }),
    ).rejects.toThrow(
      "precomputedUnitDimensionIds requires a valid experiment exposure query",
    );
  });

  it("throws when a dimension's datasource does not match the experiment's", async () => {
    (findDimensionsByIds as jest.Mock).mockResolvedValue([
      makeDimension({ id: "dim_country", datasource: "ds_other" }),
    ]);

    await expect(
      assertExperimentPrecomputedUnitDimensionIdsAreValid({
        context,
        datasource: makeDatasource(writableEphemeralPipeline),
        exposureQueryId: "exposure",
        dimensionIds: ["dim_country"],
      }),
    ).rejects.toThrow(
      'precomputedUnitDimension "dim_country" datasource does not match the experiment datasource',
    );
  });

  it("throws when a dimension's userIdType does not match the exposure query", async () => {
    (findDimensionsByIds as jest.Mock).mockResolvedValue([
      makeDimension({ id: "dim_country", userIdType: "anonymous_id" }),
    ]);

    await expect(
      assertExperimentPrecomputedUnitDimensionIdsAreValid({
        context,
        datasource: makeDatasource(writableEphemeralPipeline),
        exposureQueryId: "exposure",
        dimensionIds: ["dim_country"],
      }),
    ).rejects.toThrow(
      'precomputedUnitDimension "dim_country" userIdType does not match the experiment exposure query',
    );
  });

  it("resolves without error when every dimension is valid", async () => {
    (findDimensionsByIds as jest.Mock).mockResolvedValue([
      makeDimension({ id: "dim_country" }),
    ]);

    await expect(
      assertExperimentPrecomputedUnitDimensionIdsAreValid({
        context,
        datasource: makeDatasource(writableEphemeralPipeline),
        exposureQueryId: "exposure",
        dimensionIds: ["dim_country"],
      }),
    ).resolves.toBeUndefined();
  });

  it("accepts an experiment the Incremental Pipeline covers, and only that one", async () => {
    (findDimensionsByIds as jest.Mock).mockResolvedValue([
      makeDimension({ id: "dim_country" }),
    ]);
    const validate = (experimentId?: string) =>
      assertExperimentPrecomputedUnitDimensionIdsAreValid({
        context,
        datasource: makeDatasource({
          allowWriting: true,
          mode: "incremental",
          writeDataset: "gb",
          excludedExperimentIds: ["exp_excluded"],
        }),
        experimentId,
        exposureQueryId: "exposure",
        dimensionIds: ["dim_country"],
      });

    await expect(validate("exp_1")).resolves.toBeUndefined();
    // A new experiment has no ID yet
    await expect(validate()).resolves.toBeUndefined();
    await expect(validate("exp_excluded")).rejects.toThrow(
      "Precomputed unit dimensions require a datasource with ephemeral Pipeline Mode enabled",
    );
  });
});

describe("getRequestedPrecomputedUnitDimensionIds", () => {
  const datasource = (pipelineSettings: Record<string, unknown>) =>
    ({
      id: "ds_1",
      settings: {
        pipelineSettings,
        queries: {
          exposure: [
            {
              id: "exposure",
              userIdType: "user_id",
              userIdTypes: ["user_id", "anonymous_id"],
            },
          ],
        },
      },
    }) as unknown as DataSourceInterface;
  const experiment = (overrides: Partial<ExperimentInterface> = {}) =>
    ({
      id: "exp_1",
      project: "prj_a",
      exposureQueryId: "exposure",
      precomputedUnitDimensionIds: [],
      ...overrides,
    }) as unknown as ExperimentInterface;

  beforeEach(() => {
    jest.clearAllMocks();
    (findDimensionsByOrganization as jest.Mock).mockResolvedValue([
      makeDimension({ id: "dim_flagged", precompute: true }),
      makeDimension({ id: "dim_off", precompute: false }),
      makeDimension({
        id: "dim_other_ds",
        datasource: "ds_2",
        precompute: true,
      }),
      makeDimension({
        id: "dim_anon",
        userIdType: "anonymous_id",
        precompute: true,
      }),
      makeDimension({ id: "dim_prj_a", projects: ["prj_a"], precompute: true }),
      makeDimension({ id: "dim_prj_b", projects: ["prj_b"], precompute: true }),
    ]);
  });

  it("uses the experiment's own list over the Data Source's", async () => {
    expect(
      await getRequestedPrecomputedUnitDimensionIds({
        context,
        experiment: experiment({
          precomputedUnitDimensionIds: ["dim_x", "dim_x", "dim_y"],
        }),
        datasource: datasource(writableEphemeralPipeline),
      }),
    ).toEqual(["dim_x", "dim_y"]);
  });

  it("uses the Data Source's pre-computed dimensions of the experiment's identifier type and Project", async () => {
    expect(
      await getRequestedPrecomputedUnitDimensionIds({
        context,
        experiment: experiment(),
        datasource: datasource({ allowWriting: true, mode: "incremental" }),
      }),
    ).toEqual(["dim_flagged", "dim_prj_a"]);
    expect(
      await getRequestedPrecomputedUnitDimensionIds({
        context,
        experiment: experiment({ exposureQueryIdentifierType: "anonymous_id" }),
        datasource: datasource(writableEphemeralPipeline),
      }),
    ).toEqual(["dim_anon"]);
  });

  it("follows the override over whether the experiment lists dimensions", async () => {
    expect(
      await getRequestedPrecomputedUnitDimensionIds({
        context,
        experiment: experiment({ overridePrecomputedUnitDimensions: true }),
        datasource: datasource(writableEphemeralPipeline),
      }),
    ).toEqual([]);
    expect(
      await getRequestedPrecomputedUnitDimensionIds({
        context,
        experiment: experiment({
          precomputedUnitDimensionIds: ["dim_x"],
          overridePrecomputedUnitDimensions: false,
        }),
        datasource: datasource(writableEphemeralPipeline),
      }),
    ).toEqual(["dim_flagged", "dim_prj_a"]);
  });

  it("requests none without a writable pipeline", async () => {
    expect(
      await getRequestedPrecomputedUnitDimensionIds({
        context,
        experiment: experiment(),
        datasource: datasource({ allowWriting: false }),
      }),
    ).toEqual([]);
  });

  it("plans the Data Source's dimensions for an experiment without its own list", async () => {
    mockPipelineEligible();
    (getExposureQuery as jest.Mock).mockReturnValue({ userIdType: "user_id" });
    (findDimensionsByIds as jest.Mock).mockImplementation(async (ids) =>
      ids.map((id: string) => makeDimension({ id })),
    );
    const plan = (pipelineSettings: Record<string, unknown>) =>
      planSnapshotDimensions({
        context,
        experiment: {
          ...experiment(),
          type: "standard",
          variations: [{ name: "Control" }, { name: "Treatment" }],
          phases: [{}],
        } as unknown as ExperimentInterface,
        datasource: datasource(pipelineSettings),
        runnerKind:
          pipelineSettings.mode === "incremental"
            ? "incremental-full"
            : "results",
        snapshotType: "standard",
        dimension: null,
        unitsTableDimensions: null,
      });

    const ephemeral = await plan(writableEphemeralPipeline);
    expect(ephemeral.precomputedUnitDimensionIds).toEqual([
      "dim_flagged",
      "dim_prj_a",
    ]);
    const incremental = await plan({
      ...writableEphemeralPipeline,
      mode: "incremental",
    });
    expect(incremental.queuedStandaloneDimensions).toEqual([
      "dim_flagged",
      "dim_prj_a",
    ]);
  });
});
