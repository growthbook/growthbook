import type { Response } from "express";
import { z } from "zod";
import {
  getDimensionValuesQueryValidator,
  GetDimensionValuesResponse,
  postDimensionValuesRefreshBodyValidator,
  putDimensionConfigBodyValidator,
  putDimensionValuesBodyValidator,
  putPostStratificationBodyValidator,
} from "shared/validators";
import { DimensionSlicesInterface } from "shared/types/dimension";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { getContextFromReq } from "back-end/src/services/organizations";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import {
  assertCanStartDimensionValuesRun,
  DIMENSION_VALUES_CANCELLED,
  getDimensionValues,
  getDimensionValuesRunStatuses,
  getEditableDataSource,
  saveDimensionConfig,
  saveDimensionValues,
  savePostStratification,
  startDimensionValuesRun,
} from "back-end/src/services/dimensions";
import { getIntegrationFromDatasourceId } from "back-end/src/services/datasource";
import {
  getLatestDimensionSlicesByQuery,
  getDimensionSlicesById,
  updateDimensionSlices,
} from "back-end/src/models/DimensionSlicesModel";
import { DimensionSlicesQueryRunner } from "back-end/src/queryRunners/DimensionSlicesQueryRunner";
import { NotFoundError } from "back-end/src/util/errors";

type PutDimensionConfigRequest = AuthRequest<
  z.infer<typeof putDimensionConfigBodyValidator>,
  { id: string }
>;

export const putDimensionConfig = async (
  req: PutDimensionConfigRequest,
  res: Response<{ status: 200 }>,
) => {
  const context = getContextFromReq(req);
  const datasource = await getEditableDataSource(context, req.params.id);
  await saveDimensionConfig(context, datasource, req.body.dimensionSettings);
  res.status(200).json({ status: 200 });
};

export const putPostStratification = async (
  req: AuthRequest<
    z.infer<typeof putPostStratificationBodyValidator>,
    { id: string }
  >,
  res: Response<{ status: 200 }>,
) => {
  const context = getContextFromReq(req);
  const datasource = await getEditableDataSource(context, req.params.id);
  await savePostStratification(
    context,
    datasource,
    req.body.queries,
    req.body.expectedPrecompute,
  );
  res.status(200).json({ status: 200 });
};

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

export const postDimensionValuesRefresh = async (
  req: AuthRequest<
    z.infer<typeof postDimensionValuesRefreshBodyValidator>,
    { id: string }
  >,
  res: Response<{ status: 200; run: DimensionSlicesInterface }>,
) => {
  const context = getContextFromReq(req);
  const datasource = await getEditableDataSource(context, req.params.id);
  const run = await startDimensionValuesRun(
    context,
    datasource,
    req.body.source.id,
  );
  res.status(200).json({ status: 200, run });
};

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
    // Marked first so a run still starting sees it or has saved its queries
    await updateDimensionSlices(latest, { cancelledAt: new Date() });
    const integration = await getIntegrationFromDatasourceId(
      context,
      datasource.id,
      true,
    );
    const current =
      (await getDimensionSlicesById(context.org.id, latest.id)) ?? latest;
    const runner = new DimensionSlicesQueryRunner(
      context,
      current,
      integration,
    );
    await runner.cancelQueries();
    // A cancelled run keeps no queries, so cancelledAt marks it stopped
    await updateDimensionSlices(current, {
      queries: [],
      error: DIMENSION_VALUES_CANCELLED,
    });
  }
  res.status(200).json({ status: 200 });
};
