import {
  ExperimentLaunchChecklistModel,
  getExperimentLaunchChecklist,
} from "back-end/src/models/ExperimentLaunchChecklistModel";

describe("getExperimentLaunchChecklist", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["false", false],
    ["0", 0],
    ["an operator object", { $ne: "" }],
  ])("returns null without querying for %s", async (_, projectId) => {
    const findOneFn = jest.spyOn(ExperimentLaunchChecklistModel, "findOne");

    const result = await getExperimentLaunchChecklist(
      "org_123",
      // @ts-expect-error non-string input from an untyped caller
      projectId,
    );

    expect(result).toBeNull();
    expect(findOneFn).not.toHaveBeenCalled();
  });

  it.each([
    ["a project id", "prj_123"],
    ["the org-level empty project id", ""],
  ])("queries by organization and %s", async (_, projectId) => {
    const findOneFn = jest
      .spyOn(ExperimentLaunchChecklistModel, "findOne")
      .mockResolvedValue({
        toJSON: () => ({ id: "elc_123", projectId, _id: "x", __v: 0 }),
      });

    const result = await getExperimentLaunchChecklist("org_123", projectId);

    expect(findOneFn).toHaveBeenCalledWith({
      organizationId: "org_123",
      projectId,
    });
    expect(result).toEqual({ id: "elc_123", projectId });
  });
});
