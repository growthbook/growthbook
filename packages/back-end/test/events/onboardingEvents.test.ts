import { GrowthBookClient } from "@growthbook/growthbook";
import { VisualChangesetInterface } from "shared/types/visual-changeset";
import { postFeatureToggle } from "back-end/src/controllers/features";
import { ExperimentChangesetOwner } from "back-end/src/services/changesetOwner";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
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

jest
  .spyOn(GrowthBookClient.prototype, "init")
  .mockResolvedValue({ success: true, source: "init" });
const logEvent = jest
  .spyOn(GrowthBookClient.prototype, "logEvent")
  .mockImplementation(() => undefined);

const logged = (event: string) =>
  logEvent.mock.calls
    .filter(([name]) => name === event)
    .map(([, properties]) => properties);

const implementations = () => logged("Experiment Implementation Added");

const { isReady } = setupApp();

describe("Experiment Implementation Added", () => {
  it("waits for a visual changeset to have a change in it", async () => {
    await isReady;
    await seedOrg();
    await insertExperiment({});
    const context = asUser("u_owner");
    const experiment = await getExperimentById(context, EXP_ID);
    if (!experiment) throw new Error("Experiment wasn't seeded");
    logEvent.mockClear();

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
    expect(implementations()).toEqual([
      {
        type: "visual",
        experiment_status: "draft",
        entity_id_hash: expect.stringMatching(/^[0-9a-f]{32}$/),
      },
    ]);

    await edit("h1 { color: blue; }");
    expect(implementations()).toHaveLength(1);
  });
});

describe("Revision Published", () => {
  it("is logged when an environment toggle publishes immediately", async () => {
    await isReady;
    await seedOrg();
    await insertFlag("flag_a", "draft", []);
    logEvent.mockClear();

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
