import type { ExperimentInterface } from "shared/types/experiment";
import type { FeatureInterface } from "shared/types/feature";
import type { DataSourceInterface } from "shared/types/datasource";
import type { HoldoutInterface, ApiUpdateHoldoutBody } from "shared/validators";
import { getHoldoutSizes } from "shared/util";
import {
  createExperiment,
  dangerouslyGetExperimentsByIdsBypassPermission,
  getExperimentsByIds,
  updateExperiment,
} from "back-end/src/models/ExperimentModel";
import {
  getFeatureProjectsByIds,
  getFeaturesByIds,
} from "back-end/src/models/FeatureModel";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { queueSDKPayloadRefresh } from "back-end/src/services/features";
import { logger } from "back-end/src/util/logger";
import type { ReqContext } from "back-end/types/request";
import {
  getHoldoutLivePayloadChanges,
  assertCanUpdateHoldout,
  assertValidHoldoutEnvironments,
  assertValidHoldoutSchedule,
  getNextScheduledStatusUpdateForStage,
  isHoldoutExperiment,
  normalizeHoldoutScheduleUpdates,
  resolveHoldoutExperimentToLink,
  setHoldoutStage,
  createHoldoutWithExperiment,
  updateHoldoutWithExperiment,
  getHoldoutLinkage,
  removeHoldoutMissingLink,
} from "back-end/src/services/holdouts";

jest.mock("back-end/src/models/ExperimentModel", () => ({
  updateExperiment: jest.fn(),
  createExperiment: jest.fn(),
  deleteExperimentByIdForOrganization: jest.fn(),
  getExperimentsByIds: jest.fn(),
  dangerouslyGetExperimentsByIdsBypassPermission: jest.fn(),
}));

jest.mock("back-end/src/models/FeatureModel", () => ({
  getFeaturesByIds: jest.fn(),
  getFeatureProjectsByIds: jest.fn(),
  removeHoldoutFromFeature: jest.fn(),
}));

jest.mock("back-end/src/services/features", () => ({
  queueSDKPayloadRefresh: jest.fn(),
}));

jest.mock("back-end/src/models/DataSourceModel", () => ({
  getDataSourceById: jest.fn(),
}));

jest.mock("back-end/src/services/holdoutNotifications", () => ({
  notifyHoldoutCreated: jest.fn(),
  notifyHoldoutStatusChanged: jest.fn(),
  notifyHoldoutNewLinkage: jest.fn(),
}));

const assignmentDatasource = {
  id: "ds_1",
  settings: {
    queries: {
      exposure: [
        {
          id: "eq_a",
          name: "A",
          userIdType: "user_id",
          userIdTypes: ["user_id", "company_id"],
        },
        {
          id: "eq_b",
          name: "B",
          userIdType: "anonymous_id",
          userIdTypes: ["user_id", "anonymous_id"],
        },
        {
          id: "eq_dropped",
          name: "Dropped",
          userIdType: "user_id",
          userIdTypes: ["anonymous_id"],
        },
        {
          id: "eq_single",
          name: "Single",
          userIdType: "user_id",
          userIdTypes: ["user_id"],
        },
      ],
    },
  },
} as unknown as DataSourceInterface;

function makeAssignmentContext(): ReqContext {
  return {
    org: { id: "org", settings: {} },
    userId: "u_1",
    models: {
      holdout: {
        create: jest.fn(async (doc) => ({ id: "hld_new", ...doc })),
        update: jest.fn(),
      },
      metricGroups: { getAll: jest.fn(async () => []) },
    },
  } as unknown as ReqContext;
}

function makeExperiment(
  overrides: Partial<ExperimentInterface> = {},
): ExperimentInterface {
  return {
    type: "holdout",
    phases: [{ coverage: 0.1 }],
    ...overrides,
  } as unknown as ExperimentInterface;
}

function makeHoldoutExperiment(
  phases: { coverage: number }[],
): ExperimentInterface & { type: "holdout" } {
  return makeExperiment({
    type: "holdout",
    phases: phases as unknown as ExperimentInterface["phases"],
  }) as ExperimentInterface & { type: "holdout" };
}

describe("isHoldoutExperiment", () => {
  it("returns true for holdout experiments", () => {
    expect(isHoldoutExperiment(makeExperiment({ type: "holdout" }))).toBe(true);
  });

  it("returns false for non-holdout experiment types", () => {
    expect(isHoldoutExperiment(makeExperiment({ type: "standard" }))).toBe(
      false,
    );
    expect(
      isHoldoutExperiment(makeExperiment({ type: "multi-armed-bandit" })),
    ).toBe(false);
  });

  it("returns false when type is missing", () => {
    expect(isHoldoutExperiment(makeExperiment({ type: undefined }))).toBe(
      false,
    );
  });
});

describe("getHoldoutLivePayloadChanges", () => {
  const experiment = makeHoldoutExperiment([{ coverage: 0.1 }]);

  it("reports a change when coverage differs from phase 0", () => {
    expect(getHoldoutLivePayloadChanges(experiment, 0.2)).toEqual({
      changesLivePayload: true,
      changedFields: ["coverage"],
    });
  });

  it("reports no change when coverage matches phase 0", () => {
    expect(getHoldoutLivePayloadChanges(experiment, 0.1)).toEqual({
      changesLivePayload: false,
      changedFields: [],
    });
  });

  it("reports no change when coverage is undefined (unchanged)", () => {
    expect(getHoldoutLivePayloadChanges(experiment, undefined)).toEqual({
      changesLivePayload: false,
      changedFields: [],
    });
  });

  it("uses phase 0 as the payload phase, ignoring later phases", () => {
    const multiPhase = makeHoldoutExperiment([
      { coverage: 0.1 },
      { coverage: 0.9 },
    ]);
    // Matches phase 0 (0.1) -> no change, even though phase 1 differs.
    expect(
      getHoldoutLivePayloadChanges(multiPhase, 0.1).changesLivePayload,
    ).toBe(false);
    // Differs from phase 0 -> change.
    expect(
      getHoldoutLivePayloadChanges(multiPhase, 0.5).changesLivePayload,
    ).toBe(true);
  });
});

const NOW = new Date("2026-07-28T12:00:00.000Z");
const PAST = new Date("2026-07-01T00:00:00.000Z");
const SOON = new Date("2026-08-01T00:00:00.000Z");
const LATER = new Date("2026-09-01T00:00:00.000Z");
const LATEST = new Date("2026-10-01T00:00:00.000Z");

const draft = { status: "draft" as const };
const running = { status: "running" as const };
const stopped = { status: "stopped" as const };

const holdout = (
  overrides: Partial<{
    statusUpdateSchedule: Parameters<
      typeof normalizeHoldoutScheduleUpdates
    >[0]["holdout"]["statusUpdateSchedule"];
    nextScheduledStatusUpdate: Parameters<
      typeof normalizeHoldoutScheduleUpdates
    >[0]["holdout"]["nextScheduledStatusUpdate"];
    analysisStartDate: Date;
  }> = {},
) => ({
  statusUpdateSchedule: null,
  nextScheduledStatusUpdate: null,
  analysisStartDate: undefined,
  ...overrides,
});

describe("normalizeHoldoutScheduleUpdates", () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe("clearing and absent input", () => {
    it("clears both fields when the schedule is explicitly null", () => {
      expect(
        normalizeHoldoutScheduleUpdates({
          holdout: holdout({
            statusUpdateSchedule: { startAt: SOON },
            nextScheduledStatusUpdate: { type: "start", date: SOON },
          }),
          experiment: draft,
          scheduleInput: null,
        }),
      ).toEqual({
        statusUpdateSchedule: null,
        nextScheduledStatusUpdate: null,
      });
    });

    it("preserves the stored values when no schedule is sent", () => {
      const stored = holdout({
        statusUpdateSchedule: { startAt: SOON },
        nextScheduledStatusUpdate: { type: "start", date: SOON },
      });
      expect(
        normalizeHoldoutScheduleUpdates({
          holdout: stored,
          experiment: draft,
          scheduleInput: undefined,
        }),
      ).toEqual({
        statusUpdateSchedule: { startAt: SOON },
        nextScheduledStatusUpdate: { type: "start", date: SOON },
      });
    });
  });

  describe("partial merges", () => {
    it("keeps stored dates that the request omits", () => {
      const result = normalizeHoldoutScheduleUpdates({
        holdout: holdout({
          statusUpdateSchedule: { startAt: SOON, stopAt: LATEST },
        }),
        experiment: draft,
        scheduleInput: { startAnalysisPeriodAt: LATER },
      });
      expect(result.statusUpdateSchedule).toEqual({
        startAt: SOON,
        startAnalysisPeriodAt: LATER,
        stopAt: LATEST,
      });
    });

    it("clears an individual date when it is sent as empty", () => {
      const result = normalizeHoldoutScheduleUpdates({
        holdout: holdout({
          statusUpdateSchedule: { startAt: SOON, stopAt: LATEST },
        }),
        experiment: draft,
        scheduleInput: { stopAt: "" },
      });
      expect(result.statusUpdateSchedule).toEqual({
        startAt: SOON,
        stopAt: undefined,
      });
    });

    it("coerces ISO strings to Dates", () => {
      const result = normalizeHoldoutScheduleUpdates({
        holdout: holdout(),
        experiment: draft,
        scheduleInput: { startAt: SOON.toISOString() },
      });
      expect(result.statusUpdateSchedule?.startAt).toEqual(SOON);
    });
  });

  describe("choosing the next scheduled transition", () => {
    it("picks the earliest future date", () => {
      const result = normalizeHoldoutScheduleUpdates({
        holdout: holdout(),
        experiment: draft,
        scheduleInput: {
          startAt: SOON,
          startAnalysisPeriodAt: LATER,
          stopAt: LATEST,
        },
      });
      expect(result.nextScheduledStatusUpdate).toEqual({
        type: "start",
        date: SOON,
      });
    });

    it("ignores dates in the past", () => {
      const result = normalizeHoldoutScheduleUpdates({
        holdout: holdout(),
        experiment: draft,
        scheduleInput: { startAt: PAST, stopAt: LATEST },
      });
      expect(result.nextScheduledStatusUpdate).toEqual({
        type: "stop",
        date: LATEST,
      });
    });

    it("returns null when every date is in the past", () => {
      const result = normalizeHoldoutScheduleUpdates({
        holdout: holdout(),
        experiment: draft,
        scheduleInput: { startAt: PAST },
      });
      expect(result.nextScheduledStatusUpdate).toBeNull();
    });
  });

  describe("stage eligibility", () => {
    it("ignores a start date once the holdout is running", () => {
      const result = normalizeHoldoutScheduleUpdates({
        holdout: holdout(),
        experiment: running,
        scheduleInput: { startAt: SOON, stopAt: LATEST },
      });
      expect(result.nextScheduledStatusUpdate).toEqual({
        type: "stop",
        date: LATEST,
      });
    });

    it("ignores an analysis start while the holdout is still a draft", () => {
      const result = normalizeHoldoutScheduleUpdates({
        holdout: holdout(),
        experiment: draft,
        scheduleInput: { startAnalysisPeriodAt: SOON, stopAt: LATEST },
      });
      expect(result.nextScheduledStatusUpdate).toEqual({
        type: "stop",
        date: LATEST,
      });
    });

    it("ignores an analysis start once the analysis period has begun", () => {
      const result = normalizeHoldoutScheduleUpdates({
        holdout: holdout({ analysisStartDate: PAST }),
        experiment: running,
        scheduleInput: { startAnalysisPeriodAt: SOON, stopAt: LATEST },
      });
      expect(result.nextScheduledStatusUpdate).toEqual({
        type: "stop",
        date: LATEST,
      });
    });

    it("schedules the analysis start for a running holdout that has not begun analysis", () => {
      const result = normalizeHoldoutScheduleUpdates({
        holdout: holdout(),
        experiment: running,
        scheduleInput: { startAnalysisPeriodAt: SOON, stopAt: LATEST },
      });
      expect(result.nextScheduledStatusUpdate).toEqual({
        type: "startAnalysisPeriod",
        date: SOON,
      });
    });

    it("ignores every transition once the holdout is stopped", () => {
      const result = normalizeHoldoutScheduleUpdates({
        holdout: holdout(),
        experiment: stopped,
        scheduleInput: {
          startAt: SOON,
          startAnalysisPeriodAt: LATER,
          stopAt: LATEST,
        },
      });
      expect(result.nextScheduledStatusUpdate).toBeNull();
    });
  });
});

describe("getNextScheduledStatusUpdateForStage", () => {
  it("chains to the analysis start after entering running", () => {
    expect(
      getNextScheduledStatusUpdateForStage(
        { startAnalysisPeriodAt: LATER, stopAt: LATEST },
        "running",
      ),
    ).toEqual({ type: "startAnalysisPeriod", date: LATER });
  });

  it("chains to the stop after entering the analysis period", () => {
    expect(
      getNextScheduledStatusUpdateForStage(
        { stopAt: LATEST },
        "analysis-period",
      ),
    ).toEqual({ type: "stop", date: LATEST });
  });

  it("returns null when the schedule has no matching next transition", () => {
    expect(getNextScheduledStatusUpdateForStage({}, "running")).toBeNull();
    expect(
      getNextScheduledStatusUpdateForStage({}, "analysis-period"),
    ).toBeNull();
    expect(getNextScheduledStatusUpdateForStage(null, "running")).toBeNull();
  });

  it("ends the chain for stopped and draft", () => {
    expect(
      getNextScheduledStatusUpdateForStage({ stopAt: LATEST }, "stopped"),
    ).toBeNull();
    expect(
      getNextScheduledStatusUpdateForStage({ startAt: SOON }, "draft"),
    ).toBeNull();
  });
});

describe("rollbackExperimentAfterHoldoutFailure", () => {
  const mockUpdateExperiment = updateExperiment as jest.Mock;
  const mockQueueSDKPayloadRefresh = queueSDKPayloadRefresh as jest.Mock;

  const makeRollbackExperiment = (
    overrides: Partial<ExperimentInterface> = {},
  ): ExperimentInterface =>
    ({
      id: "exp_1",
      organization: "org",
      name: "Old",
      status: "running",
      phases: [{ dateEnded: undefined }],
      dateUpdated: new Date("2026-07-28T12:00:00.000Z"),
      ...overrides,
    }) as unknown as ExperimentInterface;

  const makeRollbackHoldout = (
    overrides: Partial<HoldoutInterface> = {},
  ): HoldoutInterface =>
    ({
      id: "hld_1",
      organization: "org",
      name: "Old",
      projects: [],
      environmentSettings: {},
      statusUpdateSchedule: null,
      nextScheduledStatusUpdate: null,
      analysisStartDate: undefined,
      ...overrides,
    }) as unknown as HoldoutInterface;

  const makeContext = (holdoutUpdate: jest.Mock): ReqContext =>
    ({
      org: { id: "org", settings: {} },
      models: { holdout: { update: holdoutUpdate } },
    }) as unknown as ReqContext;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("metadata updates", () => {
    it("rolls the experiment back to the fields it wrote", async () => {
      const experiment = makeRollbackExperiment();
      mockUpdateExperiment
        .mockResolvedValueOnce(makeRollbackExperiment({ name: "New" }))
        .mockResolvedValueOnce(makeRollbackExperiment({ name: "Old" }));
      const holdoutUpdate = jest
        .fn()
        .mockRejectedValue(new Error("holdout down"));

      await expect(
        updateHoldoutWithExperiment(makeContext(holdoutUpdate), {
          holdout: makeRollbackHoldout(),
          experiment,
          body: { name: "New" } as ApiUpdateHoldoutBody,
        }),
      ).rejects.toThrow("holdout down");

      expect(mockUpdateExperiment).toHaveBeenCalledTimes(2);
      const rollbackCall = mockUpdateExperiment.mock.calls[1][0];
      expect(rollbackCall.guard).toBeUndefined();
      expect(rollbackCall.changes).toEqual({ name: "Old" });
    });

    it("logs for manual reconciliation when the rollback write fails", async () => {
      mockUpdateExperiment
        .mockResolvedValueOnce(makeRollbackExperiment({ name: "New" }))
        .mockRejectedValueOnce(new Error("revert down"));
      const holdoutUpdate = jest
        .fn()
        .mockRejectedValue(new Error("holdout down"));
      const error = jest.spyOn(logger, "error").mockImplementation();

      await expect(
        updateHoldoutWithExperiment(makeContext(holdoutUpdate), {
          holdout: makeRollbackHoldout(),
          experiment: makeRollbackExperiment(),
          body: { name: "New" } as ApiUpdateHoldoutBody,
        }),
      ).rejects.toThrow("holdout down");

      expect(error).toHaveBeenCalledTimes(1);
      expect(error.mock.calls[0][1]).toContain("need reconciling by hand");
    });
  });

  describe("targeting updates", () => {
    it("mirrors targeting changes across every phase", async () => {
      const experiment = makeExperiment({
        status: "draft",
        phases: [
          {
            name: "Holdout",
            condition: "{}",
            savedGroups: [],
            coverage: 0.5,
            variationWeights: [0.5, 0.5],
          },
          {
            name: "Analysis",
            condition: "{}",
            savedGroups: [],
            coverage: 0.5,
            variationWeights: [0.5, 0.5],
          },
        ] as unknown as ExperimentInterface["phases"],
      });
      mockUpdateExperiment.mockResolvedValueOnce(experiment);
      const holdoutUpdate = jest.fn();

      const savedGroupTargeting = [{ match: "all" as const, ids: ["grp_1"] }];
      await updateHoldoutWithExperiment(makeContext(holdoutUpdate), {
        holdout: makeRollbackHoldout(),
        experiment,
        body: {
          targetingCondition: '{"country":"US"}',
          savedGroupTargeting,
          holdoutSize: 0.2,
          measurementSize: 0.3,
        } as ApiUpdateHoldoutBody,
      });

      expect(mockUpdateExperiment).toHaveBeenCalledTimes(1);
      const { changes } = mockUpdateExperiment.mock.calls[0][0];
      expect(changes.phases).toHaveLength(2);
      for (const phase of changes.phases) {
        expect(phase.condition).toBe('{"country":"US"}');
        expect(phase.savedGroups).toEqual(savedGroupTargeting);
        expect(getHoldoutSizes(phase)).toEqual({
          holdoutSize: 0.2,
          measurementSize: 0.3,
        });
      }
      // Non-targeting fields are preserved.
      expect(changes.phases[0].name).toBe("Holdout");
      expect(changes.phases[1].name).toBe("Analysis");
    });

    it("refuses sizes that add up to more than all traffic", async () => {
      const experiment = makeExperiment({
        status: "draft",
        phases: [
          { coverage: 0.5, variationWeights: [0.5, 0.5] },
        ] as unknown as ExperimentInterface["phases"],
      });

      await expect(
        updateHoldoutWithExperiment(makeContext(jest.fn()), {
          holdout: makeRollbackHoldout(),
          experiment,
          body: {
            holdoutSize: 0.25,
            measurementSize: 0.8,
          } as ApiUpdateHoldoutBody,
        }),
      ).rejects.toThrow("cannot be more than 100% of traffic");
      expect(mockUpdateExperiment).not.toHaveBeenCalled();
    });

    it("refuses one size sent without the other", async () => {
      const experiment = makeExperiment({
        status: "draft",
        phases: [
          { coverage: 0.5, variationWeights: [0.5, 0.5] },
        ] as unknown as ExperimentInterface["phases"],
      });
      const update = (body: ApiUpdateHoldoutBody) =>
        updateHoldoutWithExperiment(makeContext(jest.fn()), {
          holdout: makeRollbackHoldout(),
          experiment,
          body,
        });

      await expect(update({ holdoutSize: 0.1 })).rejects.toThrow(
        "must be sent together",
      );
      await expect(update({ measurementSize: 0.1 })).rejects.toThrow(
        "must be sent together",
      );
      expect(mockUpdateExperiment).not.toHaveBeenCalled();

      mockUpdateExperiment.mockResolvedValueOnce(experiment);
      await update({ holdoutSize: 0.25 });
      expect(mockUpdateExperiment.mock.calls[0][0].changes.phases[0]).toEqual(
        experiment.phases[0],
      );
    });

    it("refuses a size change once the holdout has started, but accepts the stored sizes", async () => {
      const experiment = makeExperiment({
        status: "running",
        phases: [
          { coverage: 0.25, variationWeights: [0.2, 0.8] },
        ] as unknown as ExperimentInterface["phases"],
      });
      const update = (body: ApiUpdateHoldoutBody) =>
        updateHoldoutWithExperiment(makeContext(jest.fn()), {
          holdout: makeRollbackHoldout(),
          experiment,
          body,
        });

      await expect(
        update({ holdoutSize: 0.05, measurementSize: 0.1 }),
      ).rejects.toThrow("cannot change after the holdout has started");
      await expect(
        update({ holdoutSize: 0.1, measurementSize: 0.2 }),
      ).rejects.toThrow("cannot change after the holdout has started");
      expect(mockUpdateExperiment).not.toHaveBeenCalled();

      mockUpdateExperiment.mockResolvedValueOnce(experiment);
      await update({ holdoutSize: 0.05, measurementSize: 0.2 });
      expect(mockUpdateExperiment.mock.calls[0][0].changes.phases).toEqual(
        experiment.phases,
      );
    });

    it("checks $savedGroups in the condition against the Saved Groups it names", async () => {
      const experiment = makeExperiment({
        phases: [
          { condition: "{}" },
        ] as unknown as ExperimentInterface["phases"],
      });
      mockUpdateExperiment.mockResolvedValue(experiment);
      const context = {
        org: { id: "org", settings: {} },
        models: {
          holdout: { update: jest.fn() },
          savedGroups: {
            getAllWithoutValues: jest.fn(async (ids: string[]) =>
              ids.includes("grp_vip")
                ? [{ id: "grp_vip", type: "condition", condition: "{}" }]
                : [],
            ),
          },
        },
      } as unknown as ReqContext;
      const updateCondition = (targetingCondition: string) =>
        updateHoldoutWithExperiment(context, {
          holdout: makeRollbackHoldout(),
          experiment,
          body: { targetingCondition } as ApiUpdateHoldoutBody,
        });

      await expect(
        updateCondition('{"$savedGroups":["grp_vip"]}'),
      ).resolves.toBeDefined();
      await expect(
        updateCondition('{"$savedGroups":["grp_gone"]}'),
      ).rejects.toThrow(
        'Invalid targeting condition: Saved Group "grp_gone" does not exist',
      );
    });
  });

  describe("assignment query updates", () => {
    beforeEach(() => {
      jest.mocked(getDataSourceById).mockResolvedValue(assignmentDatasource);
    });

    it("clears the old identifier when switching to an implicit query", async () => {
      const experiment = makeRollbackExperiment({
        datasource: "ds_1",
        exposureQueryId: "eq_a",
        exposureQueryIdentifierType: "company_id",
      });
      mockUpdateExperiment.mockResolvedValueOnce(experiment);

      await updateHoldoutWithExperiment(makeAssignmentContext(), {
        holdout: makeRollbackHoldout(),
        experiment,
        body: { assignmentQueryId: "eq_single" } as ApiUpdateHoldoutBody,
      });

      const { changes } = mockUpdateExperiment.mock.calls[0][0];
      expect(changes).toMatchObject({ exposureQueryId: "eq_single" });
      expect(changes).toHaveProperty("exposureQueryIdentifierType", undefined);
    });

    it("rejects switching by flat id to a query that declares several identifier types", async () => {
      const experiment = makeRollbackExperiment({
        datasource: "ds_1",
        exposureQueryId: "eq_a",
        exposureQueryIdentifierType: "company_id",
      });

      await expect(
        updateHoldoutWithExperiment(makeAssignmentContext(), {
          holdout: makeRollbackHoldout(),
          experiment,
          body: { assignmentQueryId: "eq_b" } as ApiUpdateHoldoutBody,
        }),
      ).rejects.toThrow(
        'Assignment query "B" declares several identifier types (user_id, anonymous_id). Set assignmentQuery.identifierType to choose one.',
      );
      expect(mockUpdateExperiment).not.toHaveBeenCalled();
    });

    it("keeps an implicit holdout implicit when the update echoes its resolved identifier", async () => {
      const experiment = makeRollbackExperiment({
        datasource: "ds_1",
        exposureQueryId: "eq_b",
      });
      mockUpdateExperiment.mockResolvedValueOnce(experiment);

      await updateHoldoutWithExperiment(makeAssignmentContext(), {
        holdout: makeRollbackHoldout(),
        experiment,
        body: {
          assignmentQuery: { id: "eq_b", identifierType: "anonymous_id" },
        } as ApiUpdateHoldoutBody,
      });

      expect(mockUpdateExperiment.mock.calls[0][0].changes).not.toHaveProperty(
        "exposureQueryIdentifierType",
      );
    });
  });

  describe("registered attributes", () => {
    const makeStrictContext = (): ReqContext =>
      ({
        org: {
          id: "org",
          settings: {
            environments: [{ id: "production" }],
            requireRegisteredAttributes: { isOn: true },
            attributeSchema: [{ property: "id", datatype: "string" }],
          },
        },
        models: {
          holdout: { update: jest.fn() },
          projects: { ensureProjectsExist: jest.fn() },
        },
      }) as unknown as ReqContext;

    const experiment = () =>
      makeExperiment({
        status: "running",
        hashAttribute: "id",
        phases: [
          { condition: '{"country":"US"}', coverage: 0.1 },
        ] as unknown as ExperimentInterface["phases"],
      });

    it("rejects a condition that introduces an unregistered attribute", async () => {
      await expect(
        updateHoldoutWithExperiment(makeStrictContext(), {
          holdout: makeRollbackHoldout(),
          experiment: experiment(),
          body: {
            targetingCondition: '{"made_up":"x"}',
          } as ApiUpdateHoldoutBody,
        }),
      ).rejects.toThrow(/made_up/);
    });

    it("allows a change that leaves the stored attributes alone", async () => {
      mockUpdateExperiment.mockResolvedValueOnce(experiment());
      // Echoes back the stored condition, which is already unregistered.
      await expect(
        updateHoldoutWithExperiment(makeStrictContext(), {
          holdout: makeRollbackHoldout(),
          experiment: experiment(),
          body: {
            targetingCondition: '{"country":"US"}',
          } as ApiUpdateHoldoutBody,
        }),
      ).resolves.toBeDefined();
    });
  });

  describe("payload refresh", () => {
    const makePayloadContext = (holdoutUpdate: jest.Mock): ReqContext =>
      ({
        org: { id: "org", settings: { environments: [{ id: "production" }] } },
        models: {
          holdout: { update: holdoutUpdate },
          projects: { ensureProjectsExist: jest.fn() },
        },
      }) as unknown as ReqContext;

    const withProjects = (projects: string[]) =>
      makeRollbackHoldout({
        projects,
        environmentSettings: { production: { enabled: true } },
      } as unknown as Partial<HoldoutInterface>);

    it("invalidates the old and the new keys when a running holdout moves projects", async () => {
      const holdoutUpdate = jest
        .fn()
        .mockResolvedValue(withProjects(["prj_2"]));

      await updateHoldoutWithExperiment(makePayloadContext(holdoutUpdate), {
        holdout: withProjects(["prj_1"]),
        experiment: makeExperiment({ status: "running" }),
        body: { projects: ["prj_2"] } as ApiUpdateHoldoutBody,
      });

      expect(mockQueueSDKPayloadRefresh).toHaveBeenCalledTimes(1);
      const { payloadKeys } = mockQueueSDKPayloadRefresh.mock.calls[0][0];
      expect(payloadKeys).toEqual(
        expect.arrayContaining([
          { environment: "production", project: "prj_2" },
          { environment: "production", project: "prj_1" },
        ]),
      );
    });

    it("skips the refresh when the holdout is not running", async () => {
      const holdoutUpdate = jest
        .fn()
        .mockResolvedValue(withProjects(["prj_2"]));

      await updateHoldoutWithExperiment(makePayloadContext(holdoutUpdate), {
        holdout: withProjects(["prj_1"]),
        experiment: makeExperiment({ status: "draft" }),
        body: { projects: ["prj_2"] } as ApiUpdateHoldoutBody,
      });

      expect(mockQueueSDKPayloadRefresh).not.toHaveBeenCalled();
    });

    it("skips the refresh for a metadata-only change", async () => {
      const holdoutUpdate = jest
        .fn()
        .mockResolvedValue(withProjects(["prj_1"]));
      mockUpdateExperiment.mockResolvedValueOnce(
        makeExperiment({ status: "running" }),
      );

      await updateHoldoutWithExperiment(makePayloadContext(holdoutUpdate), {
        holdout: withProjects(["prj_1"]),
        experiment: makeExperiment({ status: "running" }),
        body: { description: "new" } as ApiUpdateHoldoutBody,
      });

      expect(mockQueueSDKPayloadRefresh).not.toHaveBeenCalled();
    });
  });

  describe("lifecycle transitions", () => {
    it("rolls back to the status and phases it wrote", async () => {
      const experiment = makeRollbackExperiment({ status: "running" });
      mockUpdateExperiment
        .mockResolvedValueOnce(makeRollbackExperiment({ status: "stopped" }))
        .mockResolvedValueOnce(makeRollbackExperiment({ status: "running" }));
      const holdoutUpdate = jest
        .fn()
        .mockRejectedValue(new Error("holdout down"));

      await expect(
        setHoldoutStage(makeContext(holdoutUpdate), {
          holdout: makeRollbackHoldout(),
          experiment,
          stage: "stopped",
        }),
      ).rejects.toThrow("holdout down");

      expect(mockUpdateExperiment).toHaveBeenCalledTimes(2);
      const rollbackCall = mockUpdateExperiment.mock.calls[1][0];
      expect(rollbackCall.guard).toBeUndefined();
      expect(rollbackCall.changes.status).toBe("running");
    });

    it("refreshes anyway when the rollback itself fails", async () => {
      // The experiment write stands, and payload eligibility reads its status,
      // so the cache no longer matches the database.
      const experiment = makeExperiment({ status: "running" });
      mockUpdateExperiment
        .mockResolvedValueOnce(makeExperiment({ status: "stopped" }))
        .mockRejectedValueOnce(new Error("experiment down"));
      const holdoutUpdate = jest
        .fn()
        .mockRejectedValue(new Error("holdout down"));

      await expect(
        setHoldoutStage(makeContext(holdoutUpdate), {
          holdout: makeRollbackHoldout(),
          experiment,
          stage: "stopped",
        }),
      ).rejects.toThrow("holdout down");

      const events = mockQueueSDKPayloadRefresh.mock.calls.map(
        ([arg]) => arg.auditContext.event,
      );
      expect(events).toEqual(["Rollback failed: Status changed to stopped"]);
    });

    it("never queues the forward refresh when the holdout write is rolled back", async () => {
      const experiment = makeExperiment({ status: "running" });
      mockUpdateExperiment
        .mockResolvedValueOnce(makeExperiment({ status: "stopped" }))
        .mockResolvedValueOnce(makeExperiment({ status: "running" }));
      const holdoutUpdate = jest
        .fn()
        .mockRejectedValue(new Error("holdout down"));

      await expect(
        setHoldoutStage(makeContext(holdoutUpdate), {
          holdout: makeRollbackHoldout(),
          experiment,
          stage: "stopped",
        }),
      ).rejects.toThrow("holdout down");

      const events = mockQueueSDKPayloadRefresh.mock.calls.map(
        ([arg]) => arg.auditContext.event,
      );
      // Only the reverted-state refresh runs, not the forward one.
      expect(events).toEqual(["Reverted: Status changed to stopped"]);
    });
  });
});

describe("assertValidHoldoutEnvironments", () => {
  const context = {
    org: {
      id: "org",
      settings: {
        environments: [{ id: "production" }, { id: "staging" }],
      },
    },
  } as unknown as ReqContext;

  it("passes when every id exists in the org", () => {
    expect(() =>
      assertValidHoldoutEnvironments(context, {
        production: { enabled: true },
        staging: { enabled: false },
      }),
    ).not.toThrow();
  });

  it("throws when an id does not exist in the org", () => {
    expect(() =>
      assertValidHoldoutEnvironments(context, {
        production: { enabled: true },
        made_up: { enabled: true },
      }),
    ).toThrow(/Invalid environment: made_up/);
  });

  it("is a no-op for undefined or null", () => {
    expect(() =>
      assertValidHoldoutEnvironments(context, undefined),
    ).not.toThrow();
    expect(() => assertValidHoldoutEnvironments(context, null)).not.toThrow();
  });

  it("tolerates ids already stored on the holdout", () => {
    expect(() =>
      assertValidHoldoutEnvironments(
        context,
        { deleted: { enabled: false } },
        { deleted: { enabled: true } },
      ),
    ).not.toThrow();
  });

  it("still rejects newly introduced ids on update", () => {
    expect(() =>
      assertValidHoldoutEnvironments(
        context,
        { deleted: { enabled: false }, made_up: { enabled: true } },
        { deleted: { enabled: true } },
      ),
    ).toThrow(/Invalid environment: made_up/);
  });
});

describe("assertValidHoldoutSchedule", () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("is a no-op for an absent schedule", () => {
    expect(() =>
      assertValidHoldoutSchedule({ schedule: null, currentStage: "draft" }),
    ).not.toThrow();
    expect(() =>
      assertValidHoldoutSchedule({
        schedule: undefined,
        currentStage: "draft",
      }),
    ).not.toThrow();
  });

  it("accepts consecutive future dates on a draft", () => {
    expect(() =>
      assertValidHoldoutSchedule({
        schedule: {
          startAt: SOON,
          startAnalysisPeriodAt: LATER,
          stopAt: LATEST,
        },
        currentStage: "draft",
      }),
    ).not.toThrow();
  });

  it("rejects dates in the past for the stage they apply to", () => {
    expect(() =>
      assertValidHoldoutSchedule({
        schedule: { startAt: PAST },
        currentStage: "draft",
      }),
    ).toThrow(/start date cannot be in the past/);
    expect(() =>
      assertValidHoldoutSchedule({
        schedule: { startAnalysisPeriodAt: PAST },
        currentStage: "running",
      }),
    ).toThrow(/analysis start date cannot be in the past/);
  });

  it("rejects a stop date that is missing the dates leading up to it", () => {
    expect(() =>
      assertValidHoldoutSchedule({
        schedule: { startAt: SOON, stopAt: LATEST },
        currentStage: "draft",
      }),
    ).toThrow(/you must also set a start date and an analysis start date/);
    expect(() =>
      assertValidHoldoutSchedule({
        schedule: { stopAt: LATEST },
        currentStage: "running",
      }),
    ).toThrow(/you must first set an analysis start date/);
  });

  it("rejects out-of-order dates", () => {
    expect(() =>
      assertValidHoldoutSchedule({
        schedule: {
          startAt: LATER,
          startAnalysisPeriodAt: SOON,
          stopAt: LATEST,
        },
        currentStage: "draft",
      }),
    ).toThrow(/must be consecutive/);
  });

  it("accepts ISO strings, as the REST API sends them", () => {
    expect(() =>
      assertValidHoldoutSchedule({
        schedule: {
          startAt: SOON.toISOString(),
          startAnalysisPeriodAt: LATER.toISOString(),
          stopAt: LATEST.toISOString(),
        },
        currentStage: "draft",
      }),
    ).not.toThrow();
    expect(() =>
      assertValidHoldoutSchedule({
        schedule: { startAt: PAST.toISOString() },
        currentStage: "draft",
      }),
    ).toThrow(/start date cannot be in the past/);
  });

  it("allows an analysis period that already started to stop at any future date", () => {
    expect(() =>
      assertValidHoldoutSchedule({
        schedule: { startAnalysisPeriodAt: LATEST, stopAt: LATER },
        currentStage: "analysis-period",
        analysisStartDate: PAST,
      }),
    ).not.toThrow();
  });
});

describe("assertCanUpdateHoldout", () => {
  const makeContext = (canRun: boolean) =>
    ({
      org: { id: "org", settings: { environments: [{ id: "production" }] } },
      permissions: {
        canUpdateHoldout: () => true,
        canRunHoldout: () => canRun,
        throwPermissionError: () => {
          throw new Error("permission denied");
        },
      },
    }) as unknown as ReqContext;

  const base = {
    holdout: {
      projects: [],
      environmentSettings: { production: { enabled: true } },
    } as unknown as HoldoutInterface,
    isTargetingChange: false,
    isScheduleChange: false,
    isArchiveChange: false,
    isRunning: true,
  };

  it("requires run permission to archive a running holdout", () => {
    // Archiving pulls it out of the live payload, same as disabling every env.
    expect(() =>
      assertCanUpdateHoldout(makeContext(false), {
        ...base,
        isArchiveChange: true,
      }),
    ).toThrow("permission denied");
    expect(() =>
      assertCanUpdateHoldout(makeContext(true), {
        ...base,
        isArchiveChange: true,
      }),
    ).not.toThrow();
  });

  it("does not require run permission to archive a holdout that is not running", () => {
    expect(() =>
      assertCanUpdateHoldout(makeContext(false), {
        ...base,
        isArchiveChange: true,
        isRunning: false,
      }),
    ).not.toThrow();
  });

  it("does not require run permission for a metadata-only change", () => {
    expect(() =>
      assertCanUpdateHoldout(makeContext(false), base),
    ).not.toThrow();
  });

  it("requires run permission for targeting and schedule changes", () => {
    expect(() =>
      assertCanUpdateHoldout(makeContext(false), {
        ...base,
        isTargetingChange: true,
      }),
    ).toThrow("permission denied");
    expect(() =>
      assertCanUpdateHoldout(makeContext(false), {
        ...base,
        isScheduleChange: true,
        isRunning: false,
      }),
    ).toThrow("permission denied");
  });

  it("requires run permission to enable an environment once a start is scheduled", () => {
    const enableProduction = (
      nextScheduledStatusUpdate: HoldoutInterface["nextScheduledStatusUpdate"],
    ) =>
      assertCanUpdateHoldout(makeContext(false), {
        ...base,
        holdout: {
          ...base.holdout,
          environmentSettings: {},
          nextScheduledStatusUpdate,
        },
        requestedEnabledEnvironments: ["production"],
        isRunning: false,
      });

    expect(() => enableProduction({ type: "start", date: SOON })).toThrow(
      "permission denied",
    );
    expect(() => enableProduction(null)).not.toThrow();
  });

  it("requires run permission in both the old and new projects to move a running holdout", () => {
    const move = (from: string, to: string) => {
      const context = makeContext(true);
      context.permissions.canRunHoldout = ({ projects }) =>
        projects.every((p) => p === "prj_mine");
      assertCanUpdateHoldout(context, {
        ...base,
        holdout: { ...base.holdout, projects: [from] },
        updatedProjects: [to],
      });
    };

    expect(() => move("prj_mine", "prj_other")).toThrow("permission denied");
    expect(() => move("prj_other", "prj_mine")).toThrow("permission denied");
    expect(() => move("prj_mine", "prj_mine")).not.toThrow();
  });
});

describe("resolveHoldoutExperimentToLink", () => {
  const context = {
    models: {
      holdout: {
        getById: async (id: string) => ({ name: `Holdout ${id}` }),
        getByIdForLinkage: async () => ({
          name: "Holdout ho_1",
          projects: ["prj_b"],
        }),
      },
    },
  } as unknown as ReqContext;
  const resolve = (
    featureHoldoutId: string | null,
    experiment: Partial<ExperimentInterface>,
  ) =>
    resolveHoldoutExperimentToLink({
      context,
      feature: { id: "flag" } as never,
      experiment: {
        holdoutId: "",
        project: "prj_b",
        status: "draft",
        linkedFeatures: [],
        ...experiment,
      } as ExperimentInterface,
      effectiveHoldout: featureHoldoutId ? { id: featureHoldoutId } : null,
    });

  it("names each refusal the way callers expect", async () => {
    await expect(resolve("ho_2", { holdoutId: "ho_1" })).rejects.toThrow(
      'experiment belongs to holdout "Holdout ho_1" but this feature flag uses holdout "Holdout ho_2"',
    );
    await expect(resolve(null, { holdoutId: "ho_1" })).rejects.toThrow(
      'this experiment belongs to holdout "Holdout ho_1", but this feature flag is not in a holdout',
    );
    await expect(resolve("ho_1", { project: "prj_a" })).rejects.toThrow(
      'holdout "Holdout ho_1" is not available in the experiment\'s Project',
    );
    await expect(resolve("ho_1", { status: "running" })).rejects.toThrow(
      'the experiment must be in "draft" status (currently "running")',
    );
    await expect(
      resolve("ho_1", { linkedFeatures: ["other"] }),
    ).rejects.toThrow("already has linked Feature Flags");
  });
});

describe("createHoldoutWithExperiment", () => {
  const input = {
    name: "Holdout",
    datasourceId: "ds_1",
    hashAttribute: "id",
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getDataSourceById).mockResolvedValue(assignmentDatasource);
    jest
      .mocked(createExperiment)
      .mockImplementation(
        async ({ data }) => ({ id: "exp_new", ...data }) as ExperimentInterface,
      );
  });

  it("leaves the experiment implicit when the query declares its legacy identifier", async () => {
    await createHoldoutWithExperiment(makeAssignmentContext(), {
      ...input,
      assignmentQueryId: "eq_b",
    });

    const { data } = jest.mocked(createExperiment).mock.calls[0][0];
    expect(data).toMatchObject({ exposureQueryId: "eq_b" });
    expect(data.exposureQueryIdentifierType).toBeUndefined();
  });

  it("rejects a query that dropped its legacy identifier", async () => {
    await expect(
      createHoldoutWithExperiment(makeAssignmentContext(), {
        ...input,
        assignmentQueryId: "eq_dropped",
      }),
    ).rejects.toThrow(
      'no longer declares its default identifier type "user_id"',
    );
    expect(createExperiment).not.toHaveBeenCalled();
  });
});

describe("holdout missing linkage", () => {
  const entry = { dateAdded: new Date() };
  const holdout = {
    id: "hld_1",
    linkedExperiments: {
      exp_ok: entry,
      exp_moved: entry,
      exp_gone: entry,
      exp_private: entry,
    },
    linkedFeatures: {
      ff_ok: entry,
      ff_moved: entry,
      ff_gone: entry,
      ff_private: entry,
    },
  } as unknown as HoldoutInterface;
  const experiment = (id: string, holdoutId: string) =>
    ({ id, name: `${id} name`, holdoutId }) as ExperimentInterface;
  const feature = (id: string, holdoutId: string | null) =>
    ({
      id,
      holdout: holdoutId ? { id: holdoutId, value: "x" } : null,
    }) as unknown as FeatureInterface;

  let canUpdate = true;
  const context = {
    org: { id: "org" },
    permissions: {
      canUpdateHoldout: () => canUpdate,
      throwPermissionError: () => {
        throw new Error("permission denied");
      },
    },
    models: {
      holdout: {
        removeExperimentFromHoldout: jest.fn(),
        removeFeatureFromHoldout: jest.fn(),
        addExperimentToHoldout: jest.fn(),
        addFeatureToHoldout: jest.fn(),
      },
    },
  } as unknown as ReqContext;
  const holdoutModel = context.models.holdout;

  beforeEach(() => {
    jest.clearAllMocks();
    canUpdate = true;
    // exp_private and ff_private exist, but the caller can't read them.
    jest
      .mocked(getExperimentsByIds)
      .mockResolvedValue([
        experiment("exp_ok", "hld_1"),
        experiment("exp_moved", "hld_other"),
      ]);
    jest
      .mocked(dangerouslyGetExperimentsByIdsBypassPermission)
      .mockResolvedValue([
        experiment("exp_ok", "hld_1"),
        experiment("exp_moved", "hld_other"),
        experiment("exp_private", "hld_1"),
      ]);
    jest
      .mocked(getFeaturesByIds)
      .mockResolvedValue([
        feature("ff_ok", "hld_1"),
        feature("ff_moved", null),
      ]);
    jest.mocked(getFeatureProjectsByIds).mockResolvedValue(
      new Map([
        ["ff_ok", undefined],
        ["ff_moved", undefined],
        ["ff_private", undefined],
      ]),
    );
  });

  it("splits what still points back from what's deleted or moved off, leaving out what the caller can't read", async () => {
    const linkage = await getHoldoutLinkage(context, holdout);
    expect(linkage.experiments.map((e) => e.id)).toEqual(["exp_ok"]);
    expect(linkage.features.map((f) => f.id)).toEqual(["ff_ok"]);
    expect(linkage.missing).toEqual({
      experiments: [
        { id: "exp_gone", name: null, problem: "deleted" },
        { id: "exp_moved", name: "exp_moved name", problem: "unlinked" },
      ],
      features: [
        { id: "ff_gone", name: null, problem: "deleted" },
        { id: "ff_moved", name: "ff_moved", problem: "unlinked" },
      ],
    });
  });

  it("removes only the broken entry it's given", async () => {
    await removeHoldoutMissingLink(context, holdout, "feature", "ff_moved");
    expect(holdoutModel.removeFeatureFromHoldout).toHaveBeenCalledTimes(1);
    expect(holdoutModel.removeFeatureFromHoldout).toHaveBeenCalledWith(
      "hld_1",
      "ff_moved",
    );
    expect(holdoutModel.removeExperimentFromHoldout).not.toHaveBeenCalled();
    expect(holdoutModel.addFeatureToHoldout).not.toHaveBeenCalled();
  });

  it.each([
    ["an entry that still belongs", "experiment", "exp_ok", true],
    ["an entry the caller can't read", "experiment", "exp_private", true],
    ["without permission to update the holdout", "feature", "ff_moved", false],
  ] as const)("refuses %s", async (_, kind, id, permitted) => {
    canUpdate = permitted;
    await expect(
      removeHoldoutMissingLink(context, holdout, kind, id),
    ).rejects.toThrow();
    expect(holdoutModel.removeExperimentFromHoldout).not.toHaveBeenCalled();
    expect(holdoutModel.removeFeatureFromHoldout).not.toHaveBeenCalled();
  });

  it("puts the entry back when a publish points it back mid-removal", async () => {
    jest
      .mocked(getFeaturesByIds)
      .mockResolvedValueOnce([
        feature("ff_ok", "hld_1"),
        feature("ff_moved", null),
      ])
      .mockResolvedValueOnce([
        feature("ff_ok", "hld_1"),
        feature("ff_moved", "hld_1"),
      ]);
    await removeHoldoutMissingLink(context, holdout, "feature", "ff_moved");
    expect(holdoutModel.removeFeatureFromHoldout).toHaveBeenCalledWith(
      "hld_1",
      "ff_moved",
    );
    expect(holdoutModel.addFeatureToHoldout).toHaveBeenCalledWith(
      "hld_1",
      "ff_moved",
    );
  });
});
