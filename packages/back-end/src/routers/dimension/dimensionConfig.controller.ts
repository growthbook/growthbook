import type { Response } from "express";
import { DimensionConfigChange } from "shared/experiments";
import { z } from "zod";
import { putDimensionConfigBodyValidator } from "shared/validators";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { getContextFromReq } from "back-end/src/services/organizations";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { saveDimensionConfig } from "back-end/src/services/dimensions";
import { usingFileConfig } from "back-end/src/init/config";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";

type PutDimensionConfigRequest = AuthRequest<
  z.infer<typeof putDimensionConfigBodyValidator>,
  { id: string }
>;

type PutDimensionConfigResponse = {
  status: 200;
  changes: DimensionConfigChange[];
};

/**
 * PUT /datasource/:id/dimension-config
 * Saves pre-compute flags from the Dimensions list.
 */
export const putDimensionConfig = async (
  req: PutDimensionConfigRequest,
  res: Response<PutDimensionConfigResponse>,
) => {
  const context = getContextFromReq(req);
  if (usingFileConfig()) {
    throw new BadRequestError(
      "Dimensions can't be changed while Data Sources are managed by config.yml",
    );
  }
  const datasource = await getDataSourceById(context, req.params.id);
  if (!datasource) {
    throw new NotFoundError("Could not find Data Source");
  }

  const changes = await saveDimensionConfig(
    context,
    datasource,
    req.body.dimensionSettings,
  );
  res.status(200).json({ status: 200, changes });
};
