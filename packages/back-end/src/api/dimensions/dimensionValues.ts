import {
  DimensionValuesUpdate,
  getDimensionValuesRefreshValidator,
  getDimensionValuesValidator,
  postDimensionValuesRefreshValidator,
  putDimensionValuesValidator,
} from "shared/validators";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { getDimensionSlicesById } from "back-end/src/models/DimensionSlicesModel";
import {
  assertNoDimensionProblems,
  getDimensionValues,
  getDimensionValuesRunColumns,
  getDimensionValuesRunStatuses,
  getEditableDataSource,
  getLatestFinishedDimensionValuesRun,
  planDimensionValues,
  startDimensionValuesRun,
  toDimensionValuesApiInterface,
  writeDimensionValues,
} from "back-end/src/services/dimensions";
import { requireConfirmation } from "back-end/src/services/confirmations";
import { NotFoundError } from "back-end/src/util/errors";
import { ApiReqContext } from "back-end/types/api";

async function getReadableDataSource(context: ApiReqContext, id: string) {
  const datasource = await getDataSourceById(context, id);
  if (!datasource) {
    throw new NotFoundError("Could not find Data Source");
  }
  return datasource;
}

export const getDimensionValuesForDataSource = createApiRequestHandler(
  getDimensionValuesValidator,
)(async (req) => {
  const datasource = await getReadableDataSource(
    req.context,
    req.params.datasourceId,
  );
  return {
    dimensionValues: toDimensionValuesApiInterface(
      datasource,
      await getDimensionValues(req.context, datasource, {}),
    ),
  };
});

export const putDimensionValues = createApiRequestHandler(
  putDimensionValuesValidator,
)(async (req) => {
  const dryRun = req.body.dryRun === true;
  const datasource = await getEditableDataSource(
    req.context,
    req.params.datasourceId,
  );
  const queryIds = new Set(
    (datasource.settings.queries?.exposure ?? []).map((q) => q.id),
  );
  const latestRuns = new Map<string, string | undefined>();
  for (const u of req.body.updates) {
    if (
      u.mode !== "topValues" ||
      !queryIds.has(u.assignmentQueryId) ||
      latestRuns.has(u.assignmentQueryId)
    ) {
      continue;
    }
    const run = await getLatestFinishedDimensionValuesRun(
      req.context,
      datasource,
      u.assignmentQueryId,
    );
    latestRuns.set(u.assignmentQueryId, run?.id);
  }
  const updates = req.body.updates.map((u): DimensionValuesUpdate => {
    const target = {
      source: { type: "exposureQuery" as const, id: u.assignmentQueryId },
      dimension: u.key,
    };
    return u.mode === "custom"
      ? { ...target, mode: "custom", values: u.values }
      : {
          ...target,
          mode: "topValues",
          run: latestRuns.get(u.assignmentQueryId),
        };
  });
  const plan = await planDimensionValues(req.context, datasource, updates);
  assertNoDimensionProblems(req.context, plan);

  if (!dryRun) {
    await requireConfirmation(req.context, {
      actions: ["settings.dataSources"],
      summary: `Set dimension values on ${datasource.name}`,
      links: [],
      pin: null,
    });
    await writeDimensionValues(req.context, datasource, plan);
  }

  const updated = { ...datasource, settings: plan.settings };
  return {
    dimensionValues: toDimensionValuesApiInterface(
      updated,
      await getDimensionValues(req.context, updated, {}),
    ),
    dryRun,
  };
});

export const postDimensionValuesRefresh = createApiRequestHandler(
  postDimensionValuesRefreshValidator,
)(async (req) => {
  const datasource = await getEditableDataSource(
    req.context,
    req.params.datasourceId,
  );
  const run = await startDimensionValuesRun(
    req.context,
    datasource,
    req.body.assignmentQueryId,
  );
  const statuses = await getDimensionValuesRunStatuses(req.context, [run]);
  return { runId: run.id, status: statuses.get(run.id) ?? "running" };
});

export const getDimensionValuesRefresh = createApiRequestHandler(
  getDimensionValuesRefreshValidator,
)(async (req) => {
  const datasource = await getReadableDataSource(
    req.context,
    req.params.datasourceId,
  );
  const run = await getDimensionSlicesById(
    req.context.org.id,
    req.params.refreshId,
  );
  if (!run || run.datasource !== datasource.id) {
    throw new NotFoundError("Could not find that refresh");
  }
  const status =
    (await getDimensionValuesRunStatuses(req.context, [run])).get(run.id) ??
    "failed";
  return {
    runId: run.id,
    assignmentQueryId: run.exposureQueryId,
    status,
    error: run.error ?? "",
    dimensions: status === "succeeded" ? getDimensionValuesRunColumns(run) : [],
  };
});
