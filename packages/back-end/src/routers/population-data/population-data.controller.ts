import { z } from "zod";
import type { Response } from "express";
import { PopulationDataInterface } from "shared/types/population-data";
import { createPopulationDataPropsValidator } from "shared/validators";
import {
  getIntegrationFromDatasourceId,
  getSourceIntegrationObject,
} from "back-end/src/services/datasource";
import { getContextFromReq } from "back-end/src/services/organizations";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { PopulationDataQueryRunner } from "back-end/src/queryRunners/PopulationDataQueryRunner";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { startPopulationDataRun } from "back-end/src/services/populationDataRuns";
import { PrivateApiErrorResponse } from "back-end/types/api";

type CreatePopulationDataProps = z.infer<
  typeof createPopulationDataPropsValidator
>;

export const postPopulationData = async (
  req: AuthRequest<CreatePopulationDataProps>,
  res: Response<
    | { status: 200; populationData: PopulationDataInterface }
    | PrivateApiErrorResponse
  >,
) => {
  const data = req.body;
  const context = getContextFromReq(req);

  const integration = await getIntegrationFromDatasourceId(
    context,
    data.datasourceId,
    true,
  );

  if (
    !context.permissions.canRunPopulationDataQueries(integration.datasource)
  ) {
    context.permissions.throwPermissionError();
  }
  if (!context.hasPremiumFeature("historical-power")) {
    return res.status(403).json({
      status: 403,
      message: "Query-based power calculations are a pro feature",
    });
  }

  // see if one exists from the last 7 days
  const populationData =
    await context.models.populationData.getRecentUsingSettings(
      data.sourceId,
      data.userIdType,
    );

  let metricIds = data.metricIds;

  // TODO hash metric and datasource to validate cache and let force refresh override
  // TODO incrementally update metrics
  if (
    !data.force &&
    populationData &&
    populationData.datasourceId === data.datasourceId
  ) {
    const populationMetrics = populationData.metrics.map((m) => m.metricId);
    // only ask for new metrics
    metricIds = data.metricIds.filter((m) => !populationMetrics.includes(m));
    if (metricIds.length === 0) {
      return res.status(200).json({
        status: 200,
        populationData,
      });
    }
    // TODO: incrementally do an update
  }

  const queryRunner = await startPopulationDataRun(context, integration, {
    metricIds,
    datasourceId: data.datasourceId,
    sourceType: data.sourceType,
    sourceId: data.sourceId,
    userIdType: data.userIdType,
  });

  res.status(200).json({
    status: 200,
    populationData: queryRunner.model,
  });
};

export const getPopulationData = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<{
    status: 200;
    populationData: PopulationDataInterface | null;
  }>,
) => {
  const context = getContextFromReq(req);

  const populationData = await context.models.populationData.getById(
    req.params.id,
  );

  if (!populationData) {
    context.throwNotFoundError("PopulationData not found");
  }

  res.status(200).json({
    status: 200,
    populationData,
  });
};

export async function cancelPopulationData(
  req: AuthRequest<null, { id: string }>,
  res: Response,
) {
  const context = getContextFromReq(req);

  const populationData = await context.models.populationData.getById(
    req.params.id,
  );

  if (!populationData) {
    return context.throwNotFoundError("Could not cancel query");
  }

  const datasource = await getDataSourceById(
    context,
    populationData.datasourceId,
  );

  if (!datasource) {
    return context.throwNotFoundError(
      "Could not cancel query, datasource not found",
    );
  }

  const integration = await getSourceIntegrationObject(context, datasource);

  const queryRunner = new PopulationDataQueryRunner(
    context,
    populationData,
    integration,
  );
  await queryRunner.cancelQueries();

  res.status(200).json({
    status: 200,
  });
}
