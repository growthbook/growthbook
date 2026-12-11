import { getCollection } from "back-end/src/util/mongo.util";
import { backfillPrecomputedDimensionsSetting } from "back-end/src/jobs/backfillPrecomputedDimensionsSetting";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

const savedValues = [{ dimension: "country", specifiedSlices: ["US", "CA"] }];
const incremental = { allowWriting: true, mode: "incremental" };

async function addOrg(id: string, settings: Record<string, unknown> = {}) {
  await getCollection("organizations").insertOne({ id, name: id, settings });
}

async function addDatasource(
  organization: string,
  pipelineSettings: Record<string, unknown>,
  dimensionMetadata = savedValues,
) {
  await getCollection("datasources").insertOne({
    id: `ds_${organization}`,
    organization,
    settings: {
      pipelineSettings,
      queries: {
        exposure: [{ id: "eq_1" }, { id: "eq_2", dimensionMetadata }],
      },
    },
  });
}

async function getSetting(id: string) {
  const org = await getCollection("organizations").findOne({ id });
  return org?.settings?.disablePrecomputedDimensions;
}

beforeAll(connectTestMongo);
afterAll(disconnectTestMongo);
beforeEach(async () => {
  await getCollection("organizations").deleteMany({});
  await getCollection("datasources").deleteMany({});
});

describe("backfillPrecomputedDimensionsSetting", () => {
  it("stores the setting as on only for unset orgs on the Incremental Pipeline with saved values", async () => {
    await addOrg("incremental");
    await addDatasource("incremental", incremental);
    await addOrg("opted_in");
    await addDatasource("opted_in", {
      allowWriting: true,
      mode: "ephemeral",
      incrementalOptInExperimentIds: ["exp_1"],
    });
    await addOrg("chose_off", { disablePrecomputedDimensions: true });
    await addDatasource("chose_off", incremental);
    await addOrg("ephemeral");
    await addDatasource("ephemeral", { allowWriting: true, mode: "ephemeral" });
    await addOrg("not_writing");
    await addDatasource("not_writing", { ...incremental, allowWriting: false });
    await addOrg("no_saved_values");
    await addDatasource("no_saved_values", incremental, [
      { dimension: "country", specifiedSlices: [] },
    ]);

    expect(await backfillPrecomputedDimensionsSetting()).toBe(2);

    expect(await getSetting("incremental")).toBe(false);
    expect(await getSetting("opted_in")).toBe(false);
    expect(await getSetting("chose_off")).toBe(true);
    expect(await getSetting("ephemeral")).toBeUndefined();
    expect(await getSetting("not_writing")).toBeUndefined();
    expect(await getSetting("no_saved_values")).toBeUndefined();

    expect(await backfillPrecomputedDimensionsSetting()).toBe(0);
  });
});
