import type { Response } from "express";
import { z } from "zod";
import {
  getDimensionValuesQueryValidator,
  GetDimensionValuesResponse,
  postDimensionValuesRefreshBodyValidator,
  putDimensionConfigBodyValidator,
  putDimensionValuesBodyValidator,
} from "shared/validators";
import { DimensionSlicesInterface } from "shared/types/dimension";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { getContextFromReq } from "back-end/src/services/organizations";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import {
  assertCanStartDimensionValuesRun,
  getDimensionValues,
  getDimensionValuesRunStatuses,
  saveDimensionConfig,
  saveDimensionValues,
} from "back-end/src/services/dimensions";
import { getIntegrationFromDatasourceId } from "back-end/src/services/datasource";
import {
  createDimensionSlices,
  getDimensionSlicesById,
  getLatestDimensionSlicesByQuery,
  updateDimensionSlices,
} from "back-end/src/models/DimensionSlicesModel";
import { DimensionSlicesQueryRunner } from "back-end/src/queryRunners/DimensionSlicesQueryRunner";
import { usingFileConfig } from "back-end/src/init/config";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";
import { ReqContext } from "back-end/types/request";

const DIMENSION_VALUES_CANCELLED = "Cancelled";

// Values runs from the Dimensions page look back 14 days, like Auto Slices
const DIMENSION_VALUES_LOOKBACK_DAYS = 14;

async function getEditableDataSource(context: ReqContext, id: string) {
  if (usingFileConfig()) {
    throw new BadRequestError(
      "Dimensions can't be changed while Data Sources are managed by config.yml",
    );
  }
  const datasource = await getDataSourceById(context, id);
  if (!datasource) {
    throw new NotFoundError("Could not find Data Source");
  }
  return datasource;
}

type PutDimensionConfigRequest = AuthRequest<
  z.infer<typeof putDimensionConfigBodyValidator>,
  { id: string }
>;

/**
 * PUT /datasource/:id/dimension-config
 * Saves pre-compute flags from the Dimensions list.
 */
export const putDimensionConfig = async (
  req: PutDimensionConfigRequest,
  res: Response<{ status: 200 }>,
) => {
  const context = getContextFromReq(req);
  const datasource = await getEditableDataSource(context, req.params.id);
  await saveDimensionConfig(context, datasource, req.body.dimensionSettings);
  res.status(200).json({ status: 200 });
};

/**
 * GET /datasource/:id/dimension-values
 * Values per assignment query and dimension, with the traffic they came from.
 */
export const getDimensionValuesForDataSource = async (
  req: AuthRequest<
    null,
    { id: string },
    z.infer<typeof getDimensionValuesQueryValidator>
  >,
  res: Response<GetDimensionValuesResponse>,
) => {
  const context = getContextFromReq(req);
  const datasource = await getDataSourceById(context, req.params.id);
  if (!datasource) {
    throw new NotFoundError("Could not find Data Source");
  }
  const queries = await getDimensionValues(context, datasource, req.query);
  res.status(200).json({ status: 200, queries });
};

/**
 * PUT /datasource/:id/dimension-values
 * Saves values for several assignment queries at once.
 */
export const putDimensionValues = async (
  req: AuthRequest<
    z.infer<typeof putDimensionValuesBodyValidator>,
    { id: string }
  >,
  res: Response<{ status: 200 }>,
) => {
  const context = getContextFromReq(req);
  const datasource = await getEditableDataSource(context, req.params.id);
  await saveDimensionValues(context, datasource, req.body.updates);
  res.status(200).json({ status: 200 });
};

/**
 * POST /datasource/:id/dimension-values/refresh
 * Starts a values run for one assignment query. Its values are saved only
 * with PUT /datasource/:id/dimension-values.
 */
export const postDimensionValuesRefresh = async (
  req: AuthRequest<
    z.infer<typeof postDimensionValuesRefreshBodyValidator>,
    { id: string }
  >,
  res: Response<{ status: 200; run: DimensionSlicesInterface }>,
) => {
  const context = getContextFromReq(req);
  const datasource = await getEditableDataSource(context, req.params.id);
  const query = assertCanStartDimensionValuesRun(
    context,
    datasource,
    req.body.source.id,
  );

  // One run per query at a time; a second click waits on the first
  const latest = (
    await getLatestDimensionSlicesByQuery(context.org.id, datasource.id)
  ).get(query.id);
  if (
    latest &&
    (await getDimensionValuesRunStatuses(context, [latest])).get(latest.id) ===
      "running"
  ) {
    res.status(200).json({ status: 200, run: latest });
    return;
  }

  const integration = await getIntegrationFromDatasourceId(
    context,
    datasource.id,
    true,
  );
  const model = await createDimensionSlices({
    organization: context.org.id,
    dataSourceId: datasource.id,
    queryId: query.id,
  });
  const runner = new DimensionSlicesQueryRunner(context, model, integration);
  let run = await runner.startAnalysis({
    exposureQueryId: query.id,
    lookbackDays: DIMENSION_VALUES_LOOKBACK_DAYS,
  });
  // A cancel that came in while the run was starting had no queries to stop
  // yet, so stop them now
  const latestState = await getDimensionSlicesById(context.org.id, run.id);
  if (latestState?.cancelledAt) {
    await runner.cancelQueries();
    run = await updateDimensionSlices(run, {
      queries: [],
      error: DIMENSION_VALUES_CANCELLED,
    });
  }
  res.status(200).json({ status: 200, run });
};

/**
 * POST /datasource/:id/dimension-values/cancel
 * Stops the query's running values refresh, if any.
 */
export const postDimensionValuesCancel = async (
  req: AuthRequest<
    z.infer<typeof postDimensionValuesRefreshBodyValidator>,
    { id: string }
  >,
  res: Response<{ status: 200 }>,
) => {
  const context = getContextFromReq(req);
  const datasource = await getEditableDataSource(context, req.params.id);
  const query = assertCanStartDimensionValuesRun(
    context,
    datasource,
    req.body.source.id,
  );

  const latest = (
    await getLatestDimensionSlicesByQuery(context.org.id, datasource.id)
  ).get(query.id);
  if (
    latest &&
    (await getDimensionValuesRunStatuses(context, [latest])).get(latest.id) ===
      "running"
  ) {
    const integration = await getIntegrationFromDatasourceId(
      context,
      datasource.id,
      true,
    );
    const runner = new DimensionSlicesQueryRunner(context, latest, integration);
    await runner.cancelQueries();
    // A cancelled run keeps no queries, like one that just started, so
    // cancelledAt is what marks it as stopped. A run still starting has no
    // queries to stop yet; the refresh request checks cancelledAt once it has.
    await updateDimensionSlices(latest, {
      queries: [],
      error: DIMENSION_VALUES_CANCELLED,
      cancelledAt: new Date(),
    });
  }
  res.status(200).json({ status: 200 });
};
