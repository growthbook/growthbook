import { ExperimentDimensionWithSpecifiedSlices } from "shared/types/integrations";
import { DataSourceInterface } from "shared/types/datasource";
import { ExperimentInterface } from "shared/validators";
import {
  SnapshotQueryRunnerKind,
  SnapshotType,
} from "shared/types/experiment-snapshot";
import { ReqContext } from "back-end/types/request";
import {
  assertResultsRunnerPostStratification,
  backfillPrecomputedDimensionsSetting,
  planSnapshotDimensions,
} from "back-end/src/services/dimensions";
import { getCollection } from "back-end/src/util/mongo.util";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

describe("assertResultsRunnerPostStratification", () => {
  const country: ExperimentDimensionWithSpecifiedSlices = {
    type: "experiment",
    id: "country",
    specifiedSlices: ["US"],
  };
  const planned = [{ id: "country", slices: ["US"] }];

  it("accepts the dimensions the metric queries run with", () => {
    expect(() =>
      assertResultsRunnerPostStratification(planned, [country]),
    ).not.toThrow();
    expect(() => assertResultsRunnerPostStratification([], [])).not.toThrow();
  });

  it("does not check a snapshot stored without planned dimensions", () => {
    expect(() =>
      assertResultsRunnerPostStratification(undefined, [country]),
    ).not.toThrow();
  });

  it.each([
    { name: "a dimension the queries lack", planned, queried: [] },
    {
      name: "a dimension that was not planned",
      planned: [],
      queried: [country],
    },
    {
      name: "other slices",
      planned: [{ id: "country", slices: ["CA"] }],
      queried: [country],
    },
  ])("refuses $name", ({ planned, queried }) => {
    expect(() =>
      assertResultsRunnerPostStratification(planned, queried),
    ).toThrow("post-stratification dimensions do not match");
  });
});

describe("planSnapshotDimensions", () => {
  const datasource = {
    id: "ds_1",
    settings: {
      queries: {
        exposure: [
          {
            id: "eq_1",
            name: "Exposure",
            userIdType: "user_id",
            query: "SELECT 1",
            dimensions: ["country", "browser", "device", "os", "plan"],
            dimensionMetadata: [
              { dimension: "country", specifiedSlices: ["US"] },
              { dimension: "browser", specifiedSlices: ["chrome"] },
              { dimension: "device", specifiedSlices: ["phone"] },
              { dimension: "os", specifiedSlices: ["ios"] },
            ],
          },
        ],
      },
    },
  } as unknown as DataSourceInterface;
  const sliced = [
    { id: "country", slices: ["US"] },
    { id: "browser", slices: ["chrome"] },
    { id: "device", slices: ["phone"] },
    { id: "os", slices: ["ios"] },
  ];
  const precomputed = sliced.map((d) => ({ ...d, id: "precomputed:" + d.id }));
  // The Incremental Pipeline's units table holds every column, unsliced
  const columns = ["country", "browser", "device", "os", "plan"].map((id) => ({
    id,
    slices: null,
  }));

  type Case = {
    runnerKind: SnapshotQueryRunnerKind;
    snapshotType?: SnapshotType;
    dimension?: string;
    disabledByOrg?: boolean;
    healthQueryOff?: true;
    experiment?: Partial<ExperimentInterface>;
    unitsTableDimensions?: string[];
    // `dimensions` when it is not just the requested dimension
    dimensions?: typeof precomputed;
    units: typeof sliced | typeof columns;
    health: typeof sliced | null;
    postStratification: typeof sliced;
  };
  const enabled = { disabledByOrg: false };
  const cluster = {
    experiment: { isClusterExperiment: true, clusterSubUnitIdentifier: "u" },
  };

  it.each<Case>([
    // The results runner writes either the snapshot's own dimensions or the
    // sliced columns to its units query.
    {
      runnerKind: "results",
      ...enabled,
      dimensions: precomputed,
      units: [],
      health: sliced,
      postStratification: sliced,
    },
    {
      runnerKind: "results",
      ...enabled,
      healthQueryOff: true,
      dimensions: precomputed,
      units: [],
      health: null,
      postStratification: sliced,
    },
    {
      runnerKind: "results",
      ...enabled,
      ...cluster,
      dimensions: precomputed.slice(0, 3),
      units: [],
      health: sliced.slice(0, 3),
      postStratification: [],
    },
    {
      runnerKind: "results",
      ...enabled,
      snapshotType: "exploratory",
      units: sliced,
      health: sliced,
      postStratification: [],
    },
    {
      runnerKind: "results",
      ...enabled,
      snapshotType: "exploratory",
      dimension: "exp:country",
      units: [],
      health: null,
      postStratification: [],
    },
    {
      runnerKind: "results",
      ...enabled,
      experiment: { type: "multi-armed-bandit" },
      units: sliced,
      health: sliced,
      postStratification: [],
    },
    {
      runnerKind: "results",
      units: sliced,
      health: sliced,
      postStratification: [],
    },
    {
      runnerKind: "results",
      healthQueryOff: true,
      units: sliced,
      health: null,
      postStratification: [],
    },
    {
      runnerKind: "results",
      disabledByOrg: true,
      units: sliced,
      health: sliced,
      postStratification: [],
    },
    // The Incremental Pipeline post-stratifies any Overall Results run, and
    // an unset organization setting counts as disabled, as on the results runner.
    {
      runnerKind: "incremental-update",
      ...enabled,
      snapshotType: "exploratory",
      units: columns,
      health: sliced,
      postStratification: sliced,
    },
    {
      runnerKind: "incremental-update",
      units: columns,
      health: sliced,
      postStratification: [],
    },
    {
      runnerKind: "incremental-update",
      ...enabled,
      unitsTableDimensions: ["country", "plan"],
      dimensions: [precomputed[0]],
      units: [columns[0], columns[4]],
      health: [sliced[0]],
      postStratification: [sliced[0]],
    },
    {
      runnerKind: "incremental-full",
      unitsTableDimensions: ["country", "plan"],
      ...enabled,
      dimensions: precomputed,
      units: columns,
      health: sliced,
      postStratification: sliced,
    },
    {
      runnerKind: "incremental-full",
      ...enabled,
      ...cluster,
      dimensions: precomputed.slice(0, 3),
      units: columns,
      health: sliced,
      postStratification: [],
    },
    {
      runnerKind: "incremental-full",
      disabledByOrg: true,
      healthQueryOff: true,
      units: columns,
      health: null,
      postStratification: [],
    },
    {
      runnerKind: "incremental-exploratory",
      ...enabled,
      snapshotType: "exploratory",
      dimension: "exp:country",
      units: [],
      health: null,
      postStratification: [],
    },
  ])(
    "plans the dimension settings of a run: %o",
    async ({
      runnerKind,
      snapshotType = "standard",
      dimension = null,
      disabledByOrg,
      healthQueryOff,
      experiment,
      unitsTableDimensions = null,
      dimensions = dimension ? [{ id: dimension }] : [],
      units,
      health,
      postStratification,
    }) => {
      const planned = await planSnapshotDimensions({
        context: {
          org: {
            id: "org_1",
            settings: {
              disablePrecomputedDimensions: disabledByOrg,
              runHealthTrafficQuery: !healthQueryOff,
            },
          },
        } as unknown as ReqContext,
        experiment: {
          id: "exp_1",
          type: "standard",
          exposureQueryId: "eq_1",
          variations: [{ name: "Control" }, { name: "Treatment" }],
          phases: [{}],
          ...experiment,
        } as unknown as ExperimentInterface,
        datasource,
        runnerKind,
        snapshotType,
        dimension,
        unitsTableDimensions,
      });

      expect(planned).toMatchObject({
        dimensions,
        precomputedUnitDimensionIds: [],
        exposureDimensions: {
          unitsQuery: units,
          healthQuery: health,
          postStratification,
        },
      });
    },
  );
});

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

describe("backfillPrecomputedDimensionsSetting", () => {
  beforeAll(connectTestMongo);
  afterAll(disconnectTestMongo);
  beforeEach(async () => {
    await getCollection("organizations").deleteMany({});
    await getCollection("datasources").deleteMany({});
  });

  it("stores unset orgs as on when they are on the Incremental Pipeline with saved values, and as off otherwise", async () => {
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
    expect(await getSetting("ephemeral")).toBe(true);
    expect(await getSetting("not_writing")).toBe(true);
    expect(await getSetting("no_saved_values")).toBe(true);

    // Moving to the Incremental Pipeline later doesn't turn it on
    await getCollection("datasources").updateOne(
      { organization: "ephemeral" },
      { $set: { "settings.pipelineSettings.mode": "incremental" } },
    );
    expect(await backfillPrecomputedDimensionsSetting()).toBe(0);
    expect(await getSetting("ephemeral")).toBe(true);
  });
});
