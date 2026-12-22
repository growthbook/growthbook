import {
  ApiTopValuesRun,
  DimensionConfigSetting,
  DimensionValuesUpdate,
  getDataSourceDimensionSettingsValidator,
  getTopValuesRunValidator,
  postDataSourceDimensionSettingsValidator,
  postTopValuesRefreshValidator,
} from "shared/validators";
import {
  getExperimentDimensionKey,
  parseDimensionId,
} from "shared/experiments";
import { DimensionSlicesInterface } from "shared/types/dimension";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { getDimensionSlicesById } from "back-end/src/models/DimensionSlicesModel";
import {
  assertCanApplyDimensionValuesRun,
  assertCanStartDimensionValuesRun,
  assertNoDimensionProblems,
  compareByRequestPath,
  DimensionChangeProblem,
  getDimensionValues,
  getDimensionValuesRunColumns,
  getDimensionValuesRunStatuses,
  getEditableDataSource,
  getJoinableDimensionValuesRun,
  getLatestFinishedDimensionValuesRun,
  planDimensionSettings,
  PostStratifiedUpdate,
  startDimensionValuesRun,
  toDimensionSettingsApiInterface,
  writeDimensionSettings,
} from "back-end/src/services/dimensions";
import { requireConfirmation } from "back-end/src/services/confirmations";
import {
  BadRequestError,
  InvalidDimensionChangesError,
  NotFoundError,
} from "back-end/src/util/errors";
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
  const dimensions = req.body.dimensions ?? [];
  const orders = req.body.postStratificationOrder ?? [];
  const keyOf = (d: (typeof dimensions)[number]) =>
    d.type === "exposure" ? getExperimentDimensionKey(d.column) : d.dimensionId;

  const exposureQueries = datasource.settings.queries?.exposure ?? [];
  const exposureKeys = new Set(
    exposureQueries.flatMap((q) =>
      (q.dimensions ?? []).map(getExperimentDimensionKey),
    ),
  );
  // Planning would read an exposure key sent as `sql` as the exposure dimension
  const requestProblems = new Map<DimensionChangeProblem, string>();
  const refused = new Set<number>();
  const seen = new Set<string>();
  dimensions.forEach((d, i) => {
    const name = d.type === "exposure" ? d.column : d.dimensionId;
    const field = d.type === "exposure" ? "column" : "dimensionId";
    let message: string | null = null;
    if (
      d.type === "sql" &&
      parseDimensionId(d.dimensionId).kind === "experiment"
    ) {
      message = `Unknown SQL Dimension: ${name}`;
    } else if (d.type === "exposure" && !exposureKeys.has(keyOf(d))) {
      message = `Unknown Exposure Dimension: ${name}`;
    } else if (seen.has(keyOf(d))) {
      message = `${name} is listed more than once. List each dimension once, with all of its changes.`;
    }
    seen.add(keyOf(d));
    if (message === null) return;
    refused.add(i);
    requestProblems.set(
      { key: keyOf(d), message },
      `dimensions[${i}].${field}`,
    );
  });
  const settable = [...dimensions.entries()].filter(([i]) => !refused.has(i));

  const indexByKey = new Map(settable.map(([i, d]) => [keyOf(d), i]));
  const precompute: DimensionConfigSetting[] = settable.flatMap(([, d]) =>
    d.precompute === undefined
      ? []
      : [{ dimension: keyOf(d), precompute: d.precompute }],
  );
  const valuesPaths: string[] = [];
  const values: DimensionValuesUpdate[] = [];
  const postStratifiedPaths: string[] = [];
  const postStratified: PostStratifiedUpdate[] = [];
  const latestRuns = new Map<string, string | undefined>();
  const queryIds = new Set(exposureQueries.map((q) => q.id));
  for (const [i, c] of settable) {
    if (c.type !== "exposure") continue;
    for (const [j, q] of (c.assignmentQueries ?? []).entries()) {
      const target = {
        source: { type: "exposureQuery" as const, id: q.id },
        dimension: getExperimentDimensionKey(c.column),
      };
      const path = `dimensions[${i}].assignmentQueries[${j}]`;
      if (q.postStratified !== undefined) {
        postStratifiedPaths.push(`${path}.postStratified`);
        postStratified.push({
          exposureQueryId: q.id,
          dimension: target.dimension,
          postStratified: q.postStratified,
        });
      }
      if (!("valuesSource" in q)) continue;
      valuesPaths.push(path);
      if (q.valuesSource === "custom") {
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
    postStratified,
    postStratificationOrder: orders.map((o) => ({
      source: { type: "exposureQuery", id: o.assignmentQueryId },
      dimensions: o.columns.map(getExperimentDimensionKey),
    })),
  });
  plan.problems.push(...requestProblems.keys());
  assertNoDimensionProblems(req.context, plan, (p) => {
    const requestPath = requestProblems.get(p);
    if (requestPath) return requestPath;
    if (p.postStratified !== undefined) {
      return postStratifiedPaths[p.postStratified];
    }
    if (p.list) {
      const orderPath = `postStratificationOrder[${p.list.index}]`;
      return p.list.entry === undefined
        ? orderPath
        : `${orderPath}.columns[${p.list.entry}]`;
    }
    if (p.index !== undefined) return valuesPaths[p.index];
    const i = indexByKey.get(p.key) ?? 0;
    const field = p.unknown
      ? dimensions[i].type === "exposure"
        ? "column"
        : "dimensionId"
      : "precompute";
    return `dimensions[${i}].${field}`;
  });

  const actions = [
    ...(plan.valuesChanged ||
    plan.changes.length ||
    plan.confirms ||
    plan.listsChanged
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

  const updated = { ...datasource, settings: plan.settings };
  // The request often doesn't list the assignment query a warning is about
  const getWarningPath = (w: (typeof plan.warnings)[number]) => {
    const order = orders.findIndex(
      (o) => o.assignmentQueryId === w.exposureQueryId,
    );
    const entry = orders[order]?.columns.indexOf(w.column) ?? -1;
    if (entry !== -1) {
      return `postStratificationOrder[${order}].columns[${entry}]`;
    }
    const i = indexByKey.get(getExperimentDimensionKey(w.column));
    return i === undefined ? "dimensions" : `dimensions[${i}]`;
  };
  return {
    dimensionSettings: toDimensionSettingsApiInterface(
      plan.settings,
      plan.sqlDimensions,
      await getDimensionValues(req.context, updated, {}),
    ),
    dryRun,
    warnings: plan.warnings
      .map((w) => ({
        path: getWarningPath(w),
        assignmentQueryId: w.exposureQueryId,
        message: w.message,
      }))
      .sort(compareByRequestPath),
  };
});

export const postTopValuesRefresh = createApiRequestHandler(
  postTopValuesRefreshValidator,
)(async (req) => {
  const applyWhenFinished = req.body.applyWhenFinished === true;
  const datasource = await getEditableDataSource(req.context, req.params.id);
  const queryIds = [...new Set(req.body.assignmentQueryIds)];
  // Checked for every query first, so a refused one starts nothing
  const errors: { path: string; message: string }[] = [];
  for (const id of queryIds) {
    try {
      assertCanStartDimensionValuesRun(req.context, datasource, id);
    } catch (e) {
      if (!(e instanceof BadRequestError)) throw e;
      errors.push({
        path: `assignmentQueryIds[${req.body.assignmentQueryIds.indexOf(id)}]`,
        message: e.message,
      });
      continue;
    }
    if (applyWhenFinished) {
      assertCanApplyDimensionValuesRun(req.context, datasource, id);
    }
  }
  if (errors.length) {
    throw new InvalidDimensionChangesError(
      errors,
      "These refreshes can't be started, so none were:",
    );
  }
  if (applyWhenFinished) {
    // A conflict found while starting would leave earlier refreshes saving
    for (const id of queryIds) {
      await getJoinableDimensionValuesRun(req.context, datasource, id, true);
    }
    await requireConfirmation(req.context, {
      actions: ["settings.dataSources"],
      summary: `Refresh and save Top Values on ${datasource.name}`,
      links: [],
      pin: null,
    });
  }
  // A failed start comes back as a failed run so the started ones aren't lost
  const topValuesRuns: ApiTopValuesRun[] = [];
  for (const id of queryIds) {
    const run = await startDimensionValuesRun(req.context, datasource, id, {
      applyWhenFinished,
      returnFailedStart: true,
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
