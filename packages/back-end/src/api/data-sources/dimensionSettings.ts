import {
  ApiDimensionSettingsChange,
  ApiTopValuesRun,
  DimensionConfigSetting,
  DimensionValuesUpdate,
  getDataSourceDimensionSettingsValidator,
  getTopValuesRunValidator,
  postDataSourceDimensionSettingsValidator,
  postTopValuesRefreshValidator,
} from "shared/validators";
import { getExperimentDimensionKey } from "shared/experiments";
import { DimensionSlicesInterface } from "shared/types/dimension";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { getDimensionSlicesById } from "back-end/src/models/DimensionSlicesModel";
import {
  assertCanApplyDimensionValuesRun,
  assertCanStartDimensionValuesRun,
  assertNoDimensionProblems,
  getDimensionValues,
  getDimensionValuesRunColumns,
  getDimensionValuesRunStatuses,
  getEditableDataSource,
  getLatestFinishedDimensionValuesRun,
  planDimensionSettings,
  startDimensionValuesRun,
  toDimensionSettingsApiInterface,
  writeDimensionSettings,
} from "back-end/src/services/dimensions";
import { requireConfirmation } from "back-end/src/services/confirmations";
import { NotFoundError } from "back-end/src/util/errors";
import { ApiReqContext } from "back-end/types/api";

async function toTopValuesRunApiInterface(
  context: ApiReqContext,
  run: DimensionSlicesInterface,
): Promise<ApiTopValuesRun> {
  // A run just started has no queries yet, which reads as running
  const status =
    (await getDimensionValuesRunStatuses(context, [run])).get(run.id) ??
    "running";
  return {
    runId: run.id,
    assignmentQueryId: run.exposureQueryId,
    status,
    error: run.error ?? "",
    applyWhenFinished: !!run.applyWhenFinished,
    columns: status === "succeeded" ? getDimensionValuesRunColumns(run) : [],
  };
}

async function getReadableDataSource(context: ApiReqContext, id: string) {
  const datasource = await getDataSourceById(context, id);
  if (!datasource) {
    throw new NotFoundError("Could not find Data Source");
  }
  return datasource;
}

export const getDataSourceDimensionSettings = createApiRequestHandler(
  getDataSourceDimensionSettingsValidator,
)(async (req) => {
  const datasource = await getReadableDataSource(req.context, req.params.id);
  const plan = await planDimensionSettings(req.context, datasource, {
    precompute: [],
    values: [],
  });
  return {
    dimensionSettings: toDimensionSettingsApiInterface(
      plan.settings,
      plan.sqlDimensions,
      await getDimensionValues(req.context, datasource, {}),
    ),
  };
});

export const postDataSourceDimensionSettings = createApiRequestHandler(
  postDataSourceDimensionSettingsValidator,
)(async (req) => {
  const dryRun = req.body.dryRun === true;
  const datasource = await getEditableDataSource(req.context, req.params.id);
  const { dimensions } = req.body;
  const keyOf = (d: (typeof dimensions)[number]) =>
    d.type === "column" ? getExperimentDimensionKey(d.column) : d.dimensionId;

  // Problems come back by key and values update, and are reported by field
  const indexByKey = new Map(dimensions.map((d, i) => [keyOf(d), i]));
  const precompute: DimensionConfigSetting[] = dimensions.flatMap((d) =>
    d.precompute === undefined
      ? []
      : [{ dimension: keyOf(d), precompute: d.precompute }],
  );
  const valuesPaths: string[] = [];
  const values: DimensionValuesUpdate[] = [];
  const latestRuns = new Map<string, string | undefined>();
  const queryIds = new Set(
    (datasource.settings.queries?.exposure ?? []).map((q) => q.id),
  );
  for (const [i, c] of dimensions.entries()) {
    if (c.type !== "column") continue;
    for (const [j, q] of (c.assignmentQueries ?? []).entries()) {
      const target = {
        source: { type: "exposureQuery" as const, id: q.id },
        dimension: getExperimentDimensionKey(c.column),
      };
      valuesPaths.push(`dimensions[${i}].assignmentQueries[${j}]`);
      if (q.mode === "custom") {
        values.push({ ...target, mode: "custom", values: q.values });
        continue;
      }
      if (!q.runId && queryIds.has(q.id) && !latestRuns.has(q.id)) {
        const run = await getLatestFinishedDimensionValuesRun(
          req.context,
          datasource,
          q.id,
        );
        latestRuns.set(q.id, run?.id);
      }
      values.push({
        ...target,
        mode: "topValues",
        run: q.runId ?? latestRuns.get(q.id),
      });
    }
  }

  const plan = await planDimensionSettings(req.context, datasource, {
    precompute,
    values,
  });
  assertNoDimensionProblems(req.context, plan, (p) => {
    if (p.index !== undefined) return valuesPaths[p.index];
    const i = indexByKey.get(p.key) ?? 0;
    const field = p.unknown
      ? dimensions[i].type === "column"
        ? "column"
        : "dimensionId"
      : "precompute";
    return `dimensions[${i}].${field}`;
  });

  const actions = [
    ...(plan.valuesChanged || plan.changes.length
      ? (["settings.dataSources"] as const)
      : []),
    ...(plan.sqlUpdates.length ? (["dimension.edit"] as const) : []),
  ];
  if (!dryRun && actions.length) {
    await requireConfirmation(req.context, {
      actions,
      summary: `Change the dimension settings of ${datasource.name}`,
      links: [],
      pin: null,
    });
    await writeDimensionSettings(req.context, datasource, plan);
  }

  const changes: ApiDimensionSettingsChange[] = [
    ...plan.changes.map((c) => ({
      type: "column" as const,
      column: c.dimension.replace(/^exp:/, ""),
      precompute: c.precompute,
      ...(c.precompute
        ? { postStratificationAddedTo: c.postStratificationExposureQueryIds }
        : {
            postStratificationRemovedFrom: c.postStratificationExposureQueryIds,
          }),
    })),
    ...plan.sqlUpdates.map(({ dimension, precompute }) => ({
      type: "sql" as const,
      dimensionId: dimension.id,
      precompute,
    })),
  ];
  const updated = { ...datasource, settings: plan.settings };
  return {
    dimensionSettings: toDimensionSettingsApiInterface(
      plan.settings,
      plan.sqlDimensions,
      await getDimensionValues(req.context, updated, {}),
    ),
    changes,
    dryRun,
  };
});

export const postTopValuesRefresh = createApiRequestHandler(
  postTopValuesRefreshValidator,
)(async (req) => {
  const applyWhenFinished = req.body.applyWhenFinished === true;
  const datasource = await getEditableDataSource(req.context, req.params.id);
  const queryIds = [...new Set(req.body.assignmentQueryIds)];
  // Checked for every query first, so a refused one starts nothing
  for (const id of queryIds) {
    assertCanStartDimensionValuesRun(req.context, datasource, id);
    if (applyWhenFinished) {
      assertCanApplyDimensionValuesRun(req.context, datasource, id);
    }
  }
  if (applyWhenFinished) {
    await requireConfirmation(req.context, {
      actions: ["settings.dataSources"],
      summary: `Refresh and save Top Values on ${datasource.name}`,
      links: [],
      pin: null,
    });
  }
  const topValuesRuns: ApiTopValuesRun[] = [];
  for (const id of queryIds) {
    const run = await startDimensionValuesRun(req.context, datasource, id, {
      applyWhenFinished,
    });
    topValuesRuns.push(await toTopValuesRunApiInterface(req.context, run));
  }
  return { topValuesRuns };
});

export const getTopValuesRun = createApiRequestHandler(
  getTopValuesRunValidator,
)(async (req) => {
  const datasource = await getReadableDataSource(req.context, req.params.id);
  const run = await getDimensionSlicesById(
    req.context.org.id,
    req.params.topValuesRunId,
  );
  if (!run || run.datasource !== datasource.id) {
    throw new NotFoundError("Could not find that refresh");
  }
  return { topValuesRun: await toTopValuesRunApiInterface(req.context, run) };
});
