import type { Response } from "express";
import {
  applyDimensionConfigChanges,
  countPrecomputedSqlDimensions,
  DimensionConfigChange,
  parseDimensionId,
} from "shared/experiments";
import { MAX_PRECOMPUTED_UNIT_DIMENSIONS } from "shared/constants";
import { DimensionSetting } from "shared/types/datasource";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { getContextFromReq } from "back-end/src/services/organizations";
import {
  getDataSourceById,
  updateDataSource,
} from "back-end/src/models/DataSourceModel";
import {
  findDimensionsByDataSource,
  updateDimension,
} from "back-end/src/models/DimensionModel";
import { datasourceHasWritableEphemeralPipeline } from "back-end/src/services/dimensions";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";
import { usingFileConfig } from "back-end/src/init/config";

type PutDimensionConfigRequest = AuthRequest<
  { dimensionSettings: DimensionSetting[] },
  { id: string }
>;

type PutDimensionConfigResponse = {
  status: 200;
  changes: DimensionConfigChange[];
};

/**
 * PUT /datasource/:id/dimension-config
 * Saves pre-compute flags from the Dimensions list. Keys are `exp:<column>`
 * for assignment query columns and the id for SQL dimensions.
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

  const isColumn = (s: DimensionSetting) =>
    parseDimensionId(s.dimension).kind === "experiment";
  const columnSettings = req.body.dimensionSettings.filter(isColumn);
  const sqlSettings = new Map(
    req.body.dimensionSettings
      .filter((s) => !isColumn(s))
      .map((s) => [s.dimension, s.precompute]),
  );

  // Everything is checked before anything is written, so a rejected save
  // leaves both collections as they were.
  const sqlDimensions = await findDimensionsByDataSource(
    datasource.id,
    context.org.id,
  );
  const sqlUpdates = [...sqlSettings].flatMap(([id, precompute]) => {
    const dimension = sqlDimensions.find((d) => d.id === id);
    if (!dimension) {
      throw new BadRequestError(`Unknown dimension: ${id}`);
    }
    if (!!dimension.precompute === precompute) return [];
    if (dimension.managedBy) {
      throw new BadRequestError(
        `${dimension.name} is managed by ${dimension.managedBy === "config" ? "config.yml" : "the API"} and can't be changed here`,
      );
    }
    if (!context.permissions.canUpdateDimension(dimension, dimension)) {
      context.permissions.throwPermissionError();
    }
    return [{ dimension, precompute }];
  });
  const turnedOn = sqlUpdates.filter((u) => u.precompute);
  if (
    turnedOn.length &&
    !datasourceHasWritableEphemeralPipeline({ context, datasource })
  ) {
    throw new BadRequestError(
      "Pre-computing a SQL dimension requires a Data Source with ephemeral Pipeline Mode enabled",
    );
  }
  const counts = countPrecomputedSqlDimensions(
    sqlDimensions.map((d) => ({
      ...d,
      precompute: sqlSettings.get(d.id) ?? d.precompute,
    })),
  );
  // Turning dimensions off never fails, even where an identifier type is
  // already over the cap.
  turnedOn.forEach(({ dimension }) => {
    if (
      (counts.get(dimension.userIdType) ?? 0) > MAX_PRECOMPUTED_UNIT_DIMENSIONS
    ) {
      throw new BadRequestError(
        `A maximum of ${MAX_PRECOMPUTED_UNIT_DIMENSIONS} dimensions per identifier type can be pre-computed`,
      );
    }
  });

  let changes: DimensionConfigChange[] = [];
  let settings = datasource.settings;
  if (columnSettings.length) {
    if (!context.permissions.canUpdateDataSourceSettings(datasource)) {
      context.permissions.throwPermissionError();
    }
    try {
      ({ settings, changes } = applyDimensionConfigChanges(
        datasource.settings,
        columnSettings,
      ));
    } catch (e) {
      throw new BadRequestError(e.message);
    }
  }

  if (changes.length) {
    await updateDataSource(
      context,
      datasource,
      { settings, dateUpdated: new Date() },
      // Only dimension settings change, never the queries' SQL
      { skipExposureQueryValidation: true },
    );
  }
  for (const { dimension, precompute } of sqlUpdates) {
    await updateDimension(context, dimension, { precompute });
  }

  res.status(200).json({ status: 200, changes });
};
