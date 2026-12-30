import type { Response } from "express";
import { addMetricToGroup } from "back-end/src/routers/metric-group/metric-group.controller";
import { getContextFromReq } from "back-end/src/services/organizations";
import { getExperimentMetricById } from "back-end/src/services/experiments";

jest.mock("back-end/src/services/organizations", () => ({
  getContextFromReq: jest.fn(),
}));
jest.mock("back-end/src/services/experiments", () => ({
  getExperimentMetricById: jest.fn(),
}));
jest.mock("back-end/src/models/DataSourceModel", () => ({
  getDataSourceById: jest.fn(),
}));
jest.mock("back-end/src/models/ExperimentModel", () => ({
  removeMetricFromExperiments: jest.fn(),
}));

const metric = {
  id: "metric_1",
  datasource: "ds_1",
  projects: ["prj_1"],
  status: "active",
};
const group = {
  id: "mg_1",
  organization: "org_1",
  datasource: "ds_1",
  projects: ["prj_1"],
  archived: false,
  metrics: ["metric_0"],
};

function arrange({
  groupOverrides = {},
  metricOverrides = {},
}: {
  groupOverrides?: Partial<typeof group>;
  metricOverrides?: Partial<typeof metric>;
} = {}) {
  const currentGroup = { ...group, ...groupOverrides };
  const updateIfUnchanged = jest.fn().mockResolvedValue(currentGroup);
  (getContextFromReq as jest.Mock).mockReturnValue({
    org: { id: group.organization },
    permissions: { canUpdateMetricGroup: () => true },
    models: {
      metricGroups: {
        getById: jest.fn().mockResolvedValue(currentGroup),
        updateIfUnchanged,
      },
    },
    throwBadRequestError(message: string) {
      throw new Error(message);
    },
  });
  (getExperimentMetricById as jest.Mock).mockResolvedValue({
    ...metric,
    ...metricOverrides,
  });
  const req = {
    params: { id: group.id, metricId: metric.id },
  } as Parameters<typeof addMetricToGroup>[0];
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  } as unknown as Response<{ status: 200 }>;
  return { currentGroup, req, res, updateIfUnchanged };
}

describe("addMetricToGroup", () => {
  afterEach(() => jest.clearAllMocks());

  it("appends the metric while preserving the existing group's order", async () => {
    const { currentGroup, req, res, updateIfUnchanged } = arrange();
    await addMetricToGroup(req, res);
    expect(updateIfUnchanged).toHaveBeenCalledWith(currentGroup, {
      metrics: ["metric_0", "metric_1"],
    });
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("treats a repeated addition as a success without another write", async () => {
    const { req, res, updateIfUnchanged } = arrange({
      groupOverrides: { metrics: ["metric_0", "metric_1"] },
    });
    await addMetricToGroup(req, res);
    expect(updateIfUnchanged).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("leaves the group unchanged when the metric uses another data source", async () => {
    const { req, res, updateIfUnchanged } = arrange({
      metricOverrides: { datasource: "other" },
    });
    await expect(addMetricToGroup(req, res)).rejects.toThrow(
      "This metric cannot be added to that metric group",
    );
    expect(updateIfUnchanged).not.toHaveBeenCalled();
  });

  it("does not report success when a concurrent edit invalidates the snapshot", async () => {
    const { req, res, updateIfUnchanged } = arrange();
    updateIfUnchanged.mockRejectedValueOnce(new Error("Concurrent edit"));
    await expect(addMetricToGroup(req, res)).rejects.toThrow("Concurrent edit");
    expect(res.status).not.toHaveBeenCalled();
  });
});
