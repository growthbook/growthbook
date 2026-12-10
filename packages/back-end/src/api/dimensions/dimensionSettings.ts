import {
  ApiDimensionSettingsChange,
  getDimensionSettingsValidator,
  postDimensionSettingsValidator,
} from "shared/validators";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import {
  assertNoDimensionProblems,
  getEditableDataSource,
  planDimensionConfig,
  toDimensionSettingsApiInterface,
  writeDimensionConfig,
} from "back-end/src/services/dimensions";
import { requireConfirmation } from "back-end/src/services/confirmations";
import { NotFoundError } from "back-end/src/util/errors";

export const getDimensionSettings = createApiRequestHandler(
  getDimensionSettingsValidator,
)(async (req) => {
  const datasource = await getDataSourceById(
    req.context,
    req.params.datasourceId,
  );
  if (!datasource) {
    throw new NotFoundError("Could not find Data Source");
  }
  // An empty plan reads the settings and SQL dimensions the way a save would
  const plan = await planDimensionConfig(req.context, datasource, []);
  return {
    dimensionSettings: toDimensionSettingsApiInterface(
      datasource,
      plan.settings,
      plan.sqlDimensions,
    ),
  };
});

export const postDimensionSettings = createApiRequestHandler(
  postDimensionSettingsValidator,
)(async (req) => {
  const dryRun = req.body.dryRun === true;
  const datasource = await getEditableDataSource(
    req.context,
    req.params.datasourceId,
  );
  const plan = await planDimensionConfig(
    req.context,
    datasource,
    req.body.dimensions.map((d) => ({
      dimension: d.key,
      precompute: d.precompute,
    })),
  );
  assertNoDimensionProblems(req.context, plan);

  const actions = [
    ...(plan.changes.length ? (["settings.dataSources"] as const) : []),
    ...(plan.sqlUpdates.length ? (["dimension.edit"] as const) : []),
  ];
  if (!dryRun && actions.length) {
    await requireConfirmation(req.context, {
      actions,
      summary: `Set which dimensions ${datasource.name} pre-computes`,
      links: [],
      pin: null,
    });
    await writeDimensionConfig(req.context, datasource, plan);
  }

  const changes: ApiDimensionSettingsChange[] = [
    ...plan.sqlUpdates.map(({ dimension, precompute }) => ({
      key: dimension.id,
      precompute,
    })),
    ...plan.changes.map((c) => ({
      key: c.dimension,
      precompute: c.precompute,
      ...(c.precompute
        ? { postStratificationAddedTo: c.postStratificationExposureQueryIds }
        : {
            postStratificationRemovedFrom: c.postStratificationExposureQueryIds,
          }),
    })),
  ];
  return {
    dimensionSettings: toDimensionSettingsApiInterface(
      datasource,
      plan.settings,
      plan.sqlDimensions,
    ),
    changes,
    dryRun,
  };
});
