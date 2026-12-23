import { ExperimentInterface } from "shared/types/experiment";
import { VisualChangesetInterface } from "shared/types/visual-changeset";
import { trackEventForContext } from "back-end/src/services/growthbook";
import { postFeatureToggle } from "back-end/src/controllers/features";
import { ExperimentChangesetOwner } from "back-end/src/services/changesetOwner";
import {
  addLinkedFeatureToExperiment,
  getExperimentById,
} from "back-end/src/models/ExperimentModel";
import {
  createVisualChangeset,
  findVisualChangesetById,
  updateVisualChange,
  updateVisualChangeset,
} from "back-end/src/models/VisualChangesetModel";
import {
  asUser,
  dashboardReq,
  EXP_ID,
  insertExperiment,
  insertFlag,
  ORG_ID,
  resSpy,
  seedOrg,
} from "../api/scheduledStart.fixture";
import { setupApp } from "../api/api.setup";

jest.mock("back-end/src/services/growthbook", () => ({
  ...jest.requireActual("back-end/src/services/growthbook"),
  trackEventForContext: jest.fn(),
}));

const logged = (event: string) =>
  jest
    .mocked(trackEventForContext)
    .mock.calls.filter(([, name]) => name === event)
    .map(([, , properties]) => properties);

const implementations = () => logged("Experiment Implementation Added");

const added = (type: string) => ({
  type,
  experiment_status: "draft",
  entity_id_hash: expect.stringMatching(/^[0-9a-f]{32}$/),
});

const { isReady } = setupApp();

describe("Experiment Implementation Added", () => {
  let context: ReturnType<typeof asUser>;
  let experiment: ExperimentInterface;

  beforeEach(async () => {
    await isReady;
    await seedOrg();
    await insertExperiment({});
    context = asUser("u_owner");
    const found = await getExperimentById(context, EXP_ID);
    if (!found) throw new Error("Experiment wasn't seeded");
    experiment = found;
    jest.mocked(trackEventForContext).mockClear();
  });

  it("waits for a visual changeset to have a change in it", async () => {
    const owner = new ExperimentChangesetOwner(context, experiment);
    const { id } = await createVisualChangeset({
      context,
      owner,
      editorUrl: "https://shop.test",
      urlPatterns: [
        { include: true, type: "simple", pattern: "https://shop.test" },
      ],
    });
    const stored = async (): Promise<VisualChangesetInterface> => {
      const changeset = await findVisualChangesetById(id, ORG_ID);
      if (!changeset) throw new Error("Changeset wasn't saved");
      return changeset;
    };
    await updateVisualChangeset({
      context,
      owner,
      visualChangeset: await stored(),
      updates: { editorUrl: "https://shop.test/cart" },
    });
    expect(implementations()).toEqual([]);

    const edit = async (css: string) =>
      updateVisualChange({
        context,
        owner,
        changesetId: id,
        visualChangeId: (await stored()).visualChanges[1].id,
        payload: { css },
      });
    await edit("h1 { color: red; }");
    expect(implementations()).toEqual([added("visual")]);

    await edit("h1 { color: blue; }");
    expect(implementations()).toHaveLength(1);
  });

  it("counts a URL Redirect as soon as it's added", async () => {
    await context.models.urlRedirects.create({
      experiment: EXP_ID,
      urlPattern: "https://shop.test/cart",
      destinationURLs: [
        { variation: "0", url: "" },
        { variation: "1", url: "https://shop.test/cart-b" },
      ],
      persistQueryString: false,
    });
    expect(implementations()).toEqual([added("redirect")]);
  });

  it("counts a flag once when two writes link it at the same time", async () => {
    await insertFlag("flag_a", "draft", []);
    await Promise.all([
      addLinkedFeatureToExperiment(context, EXP_ID, "flag_a", experiment),
      addLinkedFeatureToExperiment(context, EXP_ID, "flag_a", experiment),
    ]);
    expect(implementations()).toEqual([added("feature")]);
  });
});

describe("Revision Published", () => {
  it("is logged when an environment toggle publishes immediately", async () => {
    await isReady;
    await seedOrg();
    await insertFlag("flag_a", "draft", []);
    jest.mocked(trackEventForContext).mockClear();

    const { res, captured } = resSpy();
    await postFeatureToggle(
      dashboardReq<Parameters<typeof postFeatureToggle>[0]>(
        { environments: { production: false }, autoPublish: true },
        { params: { id: "flag_a" } },
      ),
      res,
    );

    expect(captured.status).toBe(200);
    expect(logged("Revision Published")).toEqual([
      expect.objectContaining({
        resource: "feature",
        revision_version: 3,
        sdk_connected: false,
      }),
    ]);
  });
});
