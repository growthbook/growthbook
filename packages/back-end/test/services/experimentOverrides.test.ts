import type { ReqContext } from "back-end/types/request";
import { getAllExperiments } from "back-end/src/models/ExperimentModel";
import { getExperimentOverrides } from "back-end/src/services/organizations";

jest.mock("back-end/src/models/ExperimentModel", () => ({
  getAllExperiments: jest.fn(),
}));

const experiment = (id: string, status: string) => ({
  id,
  trackingKey: id,
  status,
  archived: false,
  targetURLRegex: "^/checkout",
  phases: [{ coverage: 0.5, variationWeights: [0.5, 0.5] }],
});

describe("getExperimentOverrides", () => {
  beforeEach(() => {
    jest
      .mocked(getAllExperiments)
      .mockResolvedValue([
        experiment("running", "running"),
        experiment("draft", "draft"),
      ] as unknown as Awaited<ReturnType<typeof getAllExperiments>>);
  });
  const context = {} as ReqContext;

  it("serves a draft's details by default", async () => {
    const { overrides, expIdMapping } = await getExperimentOverrides(context);
    expect(overrides.draft).toMatchObject({
      status: "draft",
      url: "^/checkout",
      weights: [0.5, 0.5],
    });
    expect(expIdMapping.draft).toEqual({ trackingKey: "draft" });
  });

  it("keeps a hidden draft off, without its details", async () => {
    const { overrides, expIdMapping } = await getExperimentOverrides(
      context,
      undefined,
      false,
    );
    expect(overrides.draft).toEqual({ status: "draft" });
    expect(expIdMapping.draft).toBeUndefined();
    expect(overrides.running).toMatchObject({ status: "running" });
  });
});
