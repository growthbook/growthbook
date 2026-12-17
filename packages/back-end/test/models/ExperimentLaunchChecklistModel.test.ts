import {
  ExperimentLaunchChecklistModel,
  createExperimentLaunchChecklist,
  getExperimentLaunchChecklist,
} from "back-end/src/models/ExperimentLaunchChecklistModel";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

describe("getExperimentLaunchChecklist", () => {
  let orgChecklistId: string;
  let projectChecklistId: string;

  beforeAll(async () => {
    await connectTestMongo();
    orgChecklistId = (
      await createExperimentLaunchChecklist("org_1", "u_1", [], "", [])
    ).id;
    projectChecklistId = (
      await createExperimentLaunchChecklist("org_1", "u_1", [], "prj_1", [])
    ).id;
    await createExperimentLaunchChecklist("org_2", "u_1", [], "prj_1", []);
  });

  afterAll(async () => {
    await disconnectTestMongo();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("returns the project's checklist for a project id", async () => {
    const checklist = await getExperimentLaunchChecklist("org_1", "prj_1");

    expect(checklist?.id).toBe(projectChecklistId);
    expect(checklist?.organizationId).toBe("org_1");
  });

  it("returns the org-level checklist for an empty project id", async () => {
    const checklist = await getExperimentLaunchChecklist("org_1", "");

    expect(checklist?.id).toBe(orgChecklistId);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["false", false],
    ["0", 0],
    ["an operator object", { $ne: "" }],
  ])("returns null without querying for %s", async (_, projectId) => {
    const findOne = jest.spyOn(ExperimentLaunchChecklistModel, "findOne");

    const checklist = await getExperimentLaunchChecklist(
      "org_1",
      // @ts-expect-error non-string input from an untyped caller
      projectId,
    );

    expect(checklist).toBeNull();
    expect(findOne).not.toHaveBeenCalled();
  });
});
