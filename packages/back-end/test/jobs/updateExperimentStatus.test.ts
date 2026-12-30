import type { Job } from "agenda";
import { PermissionError } from "shared/util";
import type { ExperimentInterface } from "shared/types/experiment";
import {
  maxDateStopAfterFailedEnd,
  updateSingleExperimentStatus,
} from "back-end/src/jobs/updateExperimentStatus";
import {
  getExperimentById,
  updateExperiment,
} from "back-end/src/models/ExperimentModel";
import { executeExperimentStart } from "back-end/src/services/experimentChanges/changeExperimentStatus";
import {
  assertCanRunExperimentInAffectedEnvironments,
  getScheduledStatusContext,
} from "back-end/src/services/experiments";
import { notifyScheduledStatusUpdateFailed } from "back-end/src/services/experimentNotifications";

jest.mock("back-end/src/services/organizations", () => ({
  getContextForAgendaJobByOrgId: jest.fn(async () => ({
    org: { id: "org_1" },
  })),
}));
jest.mock("back-end/src/models/ExperimentModel", () => ({
  getExperimentById: jest.fn(),
  getExperimentsWithScheduledStatusUpdate: jest.fn(),
  updateExperiment: jest.fn(async ({ experiment, changes }) => ({
    ...experiment,
    ...changes,
  })),
}));
jest.mock("back-end/src/services/experimentScheduling", () => ({
  applyScheduledExperimentStop: jest.fn(),
}));
jest.mock(
  "back-end/src/services/experimentChanges/changeExperimentStatus",
  () => ({ executeExperimentStart: jest.fn() }),
);
jest.mock("back-end/src/services/experiments", () => ({
  assertCanRunExperimentInAffectedEnvironments: jest.fn(),
  getScheduledStatusContext: jest.fn(),
}));
jest.mock("back-end/src/services/experimentNotifications", () => ({
  notifyScheduledEndDecision: jest.fn(),
  notifyScheduledStatusUpdateApplied: jest.fn(),
  notifyScheduledStatusUpdateFailed: jest.fn(),
}));
jest.mock("back-end/src/services/audit", () => ({
  auditDetailsUpdate: jest.fn(() => ({})),
}));

const job = {
  attrs: { data: { experimentId: "exp_1", organization: "org_1" } },
} as unknown as Job<{ experimentId: string; organization: string }>;

const draft = {
  id: "exp_1",
  status: "draft",
  owner: "u_owner",
  nextScheduledStatusUpdate: {
    type: "start",
    date: new Date(Date.now() - 1000),
    scheduledByApiKey: "key_ci",
  },
};
const armer = { org: { id: "org_1" } };

describe("updateSingleExperimentStatus", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getExperimentById as jest.Mock).mockResolvedValue(draft);
    (getScheduledStatusContext as jest.Mock).mockResolvedValue(armer);
    (
      assertCanRunExperimentInAffectedEnvironments as jest.Mock
    ).mockResolvedValue(undefined);
  });

  it("gives up at once when the armer may no longer run the experiment", async () => {
    (
      assertCanRunExperimentInAffectedEnvironments as jest.Mock
    ).mockRejectedValue(new PermissionError("nope"));
    await updateSingleExperimentStatus(job);
    expect(executeExperimentStart).not.toHaveBeenCalled();
    expect(updateExperiment).toHaveBeenCalledWith(
      expect.objectContaining({
        changes: {
          nextScheduledStatusUpdate: null,
          scheduledStatusUpdateFailure: expect.objectContaining({
            type: "start",
            reason: expect.stringContaining("may not run the experiment"),
          }),
        },
      }),
    );
    expect(notifyScheduledStatusUpdateFailed).toHaveBeenCalledWith(
      expect.objectContaining({ willRetry: false }),
    );
  });

  it("leaves a schedule re-armed meanwhile alone, even the same action by someone else", async () => {
    (getScheduledStatusContext as jest.Mock).mockResolvedValue(null);
    (getExperimentById as jest.Mock)
      .mockResolvedValueOnce(draft)
      .mockResolvedValueOnce({
        ...draft,
        nextScheduledStatusUpdate: {
          ...draft.nextScheduledStatusUpdate,
          scheduledByApiKey: undefined,
          scheduledBy: "u_other",
        },
      });
    await updateSingleExperimentStatus(job);
    expect(updateExperiment).not.toHaveBeenCalled();
    expect(notifyScheduledStatusUpdateFailed).not.toHaveBeenCalled();
  });

  it("retries when the armer cannot be resolved yet, keeping the stamp", async () => {
    (getScheduledStatusContext as jest.Mock).mockResolvedValue(null);
    await updateSingleExperimentStatus(job);
    expect(executeExperimentStart).not.toHaveBeenCalled();
    expect(updateExperiment).toHaveBeenCalledWith(
      expect.objectContaining({
        changes: {
          nextScheduledStatusUpdate: expect.objectContaining({
            failedAttempts: 1,
            lastError: expect.stringContaining("could not be resolved"),
            scheduledByApiKey: "key_ci",
          }),
        },
      }),
    );
    expect(notifyScheduledStatusUpdateFailed).toHaveBeenCalledWith(
      expect.objectContaining({ willRetry: true }),
    );
  });
});

// Pure: the decision of what a given-up stop leaves staged, apart from the
// job's writes.
describe("maxDateStopAfterFailedEnd", () => {
  const maxDate = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
  const failedStop = {
    type: "stop" as const,
    date: new Date(Date.now() - 1000),
    scheduledBy: "u_armer",
  };
  const experiment = (schedule: Record<string, unknown>) =>
    ({
      statusUpdateSchedule: {
        stopAt: maxDate,
        endCondition: { type: "sample-size", units: 1000 },
        endConditionMetAt: new Date(Date.now() - 60 * 1000),
        ...schedule,
      },
    }) as unknown as ExperimentInterface;

  it("stages the stop date again, as the same armer, after a met end condition's stop fails", () => {
    expect(maxDateStopAfterFailedEnd(experiment({}), failedStop)).toEqual({
      type: "stop",
      date: maxDate,
      scheduledBy: "u_armer",
    });
  });

  it("stages nothing when the failed stop was the stop date itself", () => {
    expect(
      maxDateStopAfterFailedEnd(
        experiment({ endConditionMetAt: undefined }),
        failedStop,
      ),
    ).toBeNull();
  });

  it("stages nothing when the stop date has passed or a start failed", () => {
    expect(
      maxDateStopAfterFailedEnd(
        experiment({ stopAt: new Date(Date.now() - 1000) }),
        failedStop,
      ),
    ).toBeNull();
    expect(
      maxDateStopAfterFailedEnd(experiment({}), {
        ...failedStop,
        type: "start",
      }),
    ).toBeNull();
  });
});
