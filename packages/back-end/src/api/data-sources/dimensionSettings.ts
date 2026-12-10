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
  const columns = req.body.columns ?? [];
  const sqlDimensions = req.body.sqlDimensions ?? [];

  // Problems come back by key and values update, and are reported by field
  const columnIndex = new Map(
    columns.map((c, i) => [getExperimentDimensionKey(c.column), i]),
  );
  const sqlIndex = new Map(sqlDimensions.map((d, i) => [d.dimensionId, i]));
  const precompute: DimensionConfigSetting[] = [
    ...columns.flatMap((c) =>
      c.precompute === undefined
        ? []
        : [
            {
              dimension: getExperimentDimensionKey(c.column),
              precompute: c.precompute,
            },
          ],
    ),
    ...sqlDimensions.map((d) => ({
      dimension: d.dimensionId,
      precompute: d.precompute,
    })),
  ];
  const valuesPaths: string[] = [];
  const values: DimensionValuesUpdate[] = [];
  const latestRuns = new Map<string, string | undefined>();
  const queryIds = new Set(
    (datasource.settings.queries?.exposure ?? []).map((q) => q.id),
  );
  for (const [i, c] of columns.entries()) {
    for (const [j, q] of (c.assignmentQueries ?? []).entries()) {
      const target = {
        source: { type: "exposureQuery" as const, id: q.id },
        dimension: getExperimentDimensionKey(c.column),
      };
      valuesPaths.push(`columns[${i}].assignmentQueries[${j}]`);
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
    const column = columnIndex.get(p.key);
    if (column !== undefined) {
      return `columns[${column}].${p.unknown ? "column" : "precompute"}`;
    }
    return `sqlDimensions[${sqlIndex.get(p.key)}].${p.unknown ? "dimensionId" : "precompute"}`;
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
      column: c.dimension.replace(/^exp:/, ""),
      precompute: c.precompute,
      ...(c.precompute
        ? { postStratificationAddedTo: c.postStratificationExposureQueryIds }
        : {
            postStratificationRemovedFrom: c.postStratificationExposureQueryIds,
          }),
    })),
    ...plan.sqlUpdates.map(({ dimension, precompute }) => ({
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
  if (applyWhenFinished) {
    assertCanApplyDimensionValuesRun(
      req.context,
      datasource,
      req.body.assignmentQueryId,
    );
    await requireConfirmation(req.context, {
      actions: ["settings.dataSources"],
      summary: `Refresh and save Top Values on ${datasource.name}`,
      links: [],
      pin: null,
    });
  }
  const run = await startDimensionValuesRun(
    req.context,
    datasource,
    req.body.assignmentQueryId,
    { applyWhenFinished },
  );
  return { topValuesRun: await toTopValuesRunApiInterface(req.context, run) };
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
