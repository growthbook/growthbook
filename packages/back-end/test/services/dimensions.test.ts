import { ExperimentDimensionWithSpecifiedSlices } from "shared/types/integrations";
import { DataSourceInterface } from "shared/types/datasource";
import { ExperimentInterface } from "shared/validators";
import {
  SnapshotQueryRunnerKind,
  SnapshotType,
} from "shared/types/experiment-snapshot";
import { ReqContext } from "back-end/types/request";
import {
  assertCanStartDimensionValuesRun,
  assertResultsRunnerPostStratification,
  canReadExposureQueryId,
  planSnapshotDimensions,
  savePostStratification,
  splitPrecomputedDimensions,
  toDimensionSettingsApiInterface,
} from "back-end/src/services/dimensions";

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
    // An unset organization setting counts as enabled on both runners.
    {
      runnerKind: "results",
      dimensions: precomputed,
      units: [],
      health: sliced,
      postStratification: sliced,
    },
    {
      runnerKind: "results",
      disabledByOrg: true,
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
    // The Incremental Pipeline post-stratifies any Overall Results run.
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
      dimensions: precomputed,
      units: columns,
      health: sliced,
      postStratification: sliced,
    },
    {
      runnerKind: "incremental-update",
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

describe("splitPrecomputedDimensions", () => {
  const dimension = (id: string): ExperimentDimensionWithSpecifiedSlices => ({
    type: "experiment",
    id,
    specifiedSlices: ["a", "b", "c"],
  });
  const [dim1, dim2] = ["dim1", "dim2"].map(dimension);

  it("drops a post-stratification dimension that does not fit unless it is pre-computed", () => {
    // 100 * 4 * 4 = 1600 cells, so only the first is expanded
    expect(
      splitPrecomputedDimensions({
        precomputedDimensions: [dim2],
        postStratificationDimensions: [dim1, dim2],
        nVariations: 100,
      }),
    ).toEqual({ expanded: [dim1], queued: [dim2] });
    expect(
      splitPrecomputedDimensions({
        precomputedDimensions: [],
        postStratificationDimensions: [dim1, dim2],
        nVariations: 100,
      }),
    ).toEqual({ expanded: [dim1], queued: [] });
  });
});

describe("planSnapshotDimensions with saved dimension settings", () => {
  const datasourceWith = (
    settings: Partial<DataSourceInterface["settings"]>,
    postStratificationDimensions?: string[],
  ) =>
    ({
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
              postStratificationDimensions,
            },
          ],
        },
        ...settings,
      },
    }) as unknown as DataSourceInterface;

  // Plan has no values, so it can't be post-stratified, only queued
  const confirmed = datasourceWith(
    {
      exposureDimensionSettingsConfirmed: true,
      exposureDimensionSettings: [
        { dimension: "exp:country", precompute: true },
        { dimension: "exp:os", precompute: true },
        { dimension: "exp:browser", precompute: true },
        { dimension: "exp:device", precompute: false },
        { dimension: "exp:plan", precompute: true },
      ],
    },
    ["exp:os", "exp:country", "exp:plan"],
  );

  const plan = ({
    datasource = confirmed,
    runnerKind = "incremental-full",
    snapshotType = "standard",
    disabledByOrg = false,
    nVariations = 2,
    experiment,
    unitsTableDimensions = null,
    dimension = null,
  }: {
    dimension?: string | null;
    datasource?: DataSourceInterface;
    runnerKind?: SnapshotQueryRunnerKind;
    snapshotType?: SnapshotType;
    disabledByOrg?: boolean;
    nVariations?: number;
    experiment?: Partial<ExperimentInterface>;
    unitsTableDimensions?: string[] | null;
  }) =>
    planSnapshotDimensions({
      context: {
        org: {
          id: "org_1",
          settings: { disablePrecomputedDimensions: disabledByOrg },
        },
      } as unknown as ReqContext,
      experiment: {
        id: "exp_1",
        type: "standard",
        exposureQueryId: "eq_1",
        variations: Array.from({ length: nVariations }, (_, i) => ({
          name: `v${i}`,
        })),
        phases: [{}],
        ...experiment,
      } as unknown as ExperimentInterface,
      datasource,
      runnerKind,
      snapshotType,
      dimension,
      unitsTableDimensions,
    });

  const os = { id: "os", slices: ["ios"] };
  const country = { id: "country", slices: ["US"] };

  it("post-stratifies the saved list and queues the other pre-computed Exposure dimensions", async () => {
    const planned = await plan({});
    expect(planned.exposureDimensions.postStratification).toEqual([
      os,
      country,
    ]);
    expect(planned.dimensions).toEqual([
      { id: "precomputed:os", slices: ["ios"] },
      { id: "precomputed:country", slices: ["US"] },
    ]);
    expect(planned.queuedExposureDimensions).toEqual([
      { id: "exp:browser", slices: ["chrome"] },
      { id: "exp:plan" },
    ]);
  });

  it("queues a saved post-stratification dimension that does not fit the cell limit", async () => {
    // 300 * 2 * 2 = 1200 cells, so only os is expanded
    const planned = await plan({ nVariations: 300 });
    expect(planned.exposureDimensions.postStratification).toEqual([os]);
    expect(planned.queuedExposureDimensions).toEqual([
      { id: "exp:country", slices: ["US"] },
      { id: "exp:browser", slices: ["chrome"] },
      { id: "exp:plan" },
    ]);
  });

  it("queues only the Exposure dimensions without values for a cluster experiment", async () => {
    const planned = await plan({
      experiment: { isClusterExperiment: true, clusterSubUnitIdentifier: "u" },
    });
    expect(planned.queuedExposureDimensions).toEqual([{ id: "exp:plan" }]);
  });

  it("queues only the Exposure dimensions an update's units table holds", async () => {
    const planned = await plan({
      runnerKind: "incremental-update",
      unitsTableDimensions: ["country", "os"],
    });
    expect(planned.exposureDimensions.postStratification).toEqual([
      os,
      country,
    ]);
    expect(planned.queuedExposureDimensions).toEqual([]);
  });

  it.each<Parameters<typeof plan>[0]>([
    { runnerKind: "results" },
    { snapshotType: "exploratory" },
    { experiment: { type: "multi-armed-bandit" } },
    { disabledByOrg: true },
  ])("queues nothing for %o", async (args) => {
    expect((await plan(args)).queuedExposureDimensions).toEqual([]);
  });

  it.each(["results", "incremental-full"] as const)(
    "pre-computes a cluster experiment's other columns in its snapshot on %s",
    async (runnerKind) => {
      const planned = await plan({
        runnerKind,
        experiment: {
          isClusterExperiment: true,
          clusterSubUnitIdentifier: "u",
        },
      });
      expect(planned.dimensions).toEqual([
        { id: "precomputed:os", slices: ["ios"] },
        { id: "precomputed:country", slices: ["US"] },
        { id: "precomputed:browser", slices: ["chrome"] },
      ]);
    },
  );

  it("holds each of a cluster experiment's Exposure dimensions to the cell limit by itself", async () => {
    // 2 * 300 = 600 cells per dimension, though 1200 for any two together
    const planned = await plan({
      nVariations: 300,
      experiment: { isClusterExperiment: true, clusterSubUnitIdentifier: "u" },
    });
    expect(planned.dimensions).toEqual([
      { id: "precomputed:os", slices: ["ios"] },
      { id: "precomputed:country", slices: ["US"] },
      { id: "precomputed:browser", slices: ["chrome"] },
    ]);
  });

  it("queues a cluster experiment's pre-computed Exposure dimensions that its snapshot has no room for", async () => {
    // 2 * 600 = 1200 cells, over the limit for each dimension by itself
    const planned = await plan({
      nVariations: 600,
      experiment: { isClusterExperiment: true, clusterSubUnitIdentifier: "u" },
    });
    expect(planned.dimensions).toEqual([]);
    expect(planned.queuedExposureDimensions).toEqual([
      { id: "exp:country", slices: ["US"] },
      { id: "exp:os", slices: ["ios"] },
      { id: "exp:browser", slices: ["chrome"] },
      { id: "exp:plan" },
    ]);
  });

  it("pre-computes only the post-stratified Exposure dimensions on the results runner", async () => {
    // The runner post-stratifies by every dimension of the snapshot
    const planned = await plan({ runnerKind: "results" });
    expect(planned.dimensions).toEqual([
      { id: "precomputed:os", slices: ["ios"] },
      { id: "precomputed:country", slices: ["US"] },
    ]);
    expect(planned.exposureDimensions.postStratification).toEqual([
      os,
      country,
    ]);
  });

  it("buckets a manual Incremental Pipeline breakdown by the Exposure dimension's saved values", async () => {
    const manual = (dimension: string) =>
      plan({
        runnerKind: "incremental-exploratory",
        snapshotType: "exploratory",
        dimension,
      });
    expect((await manual("exp:browser")).dimensions).toEqual([
      { id: "exp:browser", slices: ["chrome"] },
    ]);
    // An Exposure dimension without saved values still splits by its raw values
    expect((await manual("exp:plan")).dimensions).toEqual([{ id: "exp:plan" }]);
  });

  it("plans an unconfirmed Data Source as before the settings existed", async () => {
    // What reading the Data Source derives: every Exposure dimension with values fits the
    // budget at 2 variations
    const unconfirmed = datasourceWith(
      {
        exposureDimensionSettings: ["country", "browser", "device", "os"]
          .map((c) => ({ dimension: `exp:${c}`, precompute: true }))
          .concat({ dimension: "exp:plan", precompute: false }),
      },
      ["exp:country", "exp:browser", "exp:device", "exp:os"],
    );
    // 300 * 2 * 2 = 1200 cells, so only the first Exposure dimension with values fits
    const planned = await plan({ datasource: unconfirmed, nVariations: 300 });
    expect(planned.exposureDimensions.postStratification).toEqual([country]);
    expect(planned.queuedExposureDimensions).toEqual([]);
  });
});

describe("dimension settings for assignment queries the user can't read", () => {
  // Can't read Project p_hidden
  const context = {
    permissions: {
      canReadMultiProjectResource: (projects: string[]) =>
        !projects.includes("p_hidden"),
      canRunHealthQueries: () => true,
      canUpdateDataSourceSettings: () => true,
      canUpdateExposureQuery: (q: { projects?: string[] }) =>
        !q.projects?.includes("p_hidden"),
      throwPermissionError: () => {
        throw new Error("Permission denied");
      },
    },
  } as unknown as ReqContext;
  const query = (id: string, projects: string[], dimensions: string[]) => ({
    id,
    name: id,
    userIdType: "user_id",
    query: "SELECT 1",
    projects,
    dimensions,
  });
  const datasource = {
    id: "ds_1",
    projects: [],
    settings: {
      exposureDimensionSettings: [
        { dimension: "exp:country", precompute: true },
        { dimension: "exp:secret", precompute: true },
      ],
      queries: {
        exposure: [
          query("visible", ["p_a"], ["country"]),
          query("hidden", ["p_hidden"], ["country", "secret"]),
        ],
      },
    },
  } as unknown as DataSourceInterface;

  it("lists only readable queries and the columns they declare", () => {
    const { dimensions } = toDimensionSettingsApiInterface(
      context,
      datasource,
      [],
      [],
    );
    expect(dimensions).toEqual([
      expect.objectContaining({
        type: "exposure",
        column: "country",
        precompute: true,
        assignmentQueries: [expect.objectContaining({ id: "visible" })],
      }),
    ]);
  });

  it("treats a hidden query as unknown when starting a refresh", () => {
    expect(() =>
      assertCanStartDimensionValuesRun(context, datasource, "hidden"),
    ).toThrow("Unknown assignment query: hidden");
    expect(
      assertCanStartDimensionValuesRun(context, datasource, "visible").id,
    ).toBe("visible");
  });

  it("treats a hidden query as unknown when saving post-stratification", async () => {
    await expect(
      savePostStratification(
        context,
        datasource,
        [{ id: "hidden", dimensions: [] }],
        [],
      ),
    ).rejects.toThrow("Unknown assignment query: hidden");
  });

  it("can't read an id that was removed or that a hidden query shares", () => {
    const shared = {
      ...datasource,
      settings: {
        queries: {
          exposure: [
            query("visible", ["p_a"], ["country"]),
            query("shared", ["p_a"], ["country"]),
            query("shared", ["p_hidden"], ["country"]),
          ],
        },
      },
    } as unknown as DataSourceInterface;
    expect(
      ["visible", "shared", "removed"].filter((id) =>
        canReadExposureQueryId(context, shared, id),
      ),
    ).toEqual(["visible"]);
  });
});
