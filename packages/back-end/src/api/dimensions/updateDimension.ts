import { updateDimensionValidator } from "shared/validators";
import { DimensionInterface } from "shared/types/dimension";
import { createApiRequestHandler } from "back-end/src/util/handler";
import {
  resolveOwnerToUserId,
  resolveOwnerEmail,
} from "back-end/src/services/owner";
import {
  findDimensionById,
  hasDimensionDatasourceAccess,
  updateDimension as updateDimensionModel,
  toDimensionApiInterface,
} from "back-end/src/models/DimensionModel";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import {
  assertDimensionPrecomputeAllowed,
  validateDimensionBeforeSave,
} from "back-end/src/services/dimensions";
import { NotFoundError } from "back-end/src/util/errors";

export const updateDimension = createApiRequestHandler(
  updateDimensionValidator,
)(async (req) => {
  const organization = req.organization.id;
  const dimension = await findDimensionById(req.params.id, organization);

  if (
    !dimension ||
    !(await hasDimensionDatasourceAccess(req.context, dimension))
  ) {
    throw new NotFoundError("Could not find dimension with that id");
  }
  if (
    !req.context.permissions.canUpdateDimension(
      dimension,
      req.body.projects ? { projects: req.body.projects } : {},
    )
  ) {
    req.context.permissions.throwPermissionError();
  }
  if (req.body.projects?.length) {
    await req.context.models.projects.ensureProjectsExist(req.body.projects);
  }
  const datasourceDoc = await getDataSourceById(
    req.context,
    req.body.datasourceId || dimension.datasource,
  );
  if (!datasourceDoc) {
    throw new Error("Invalid data source");
  }

  const updates: Partial<DimensionInterface> = {};
  if (req.body.name) updates.name = req.body.name;
  if (req.body.description !== undefined) {
    updates.description = req.body.description;
  }
  const resolvedOwner = await resolveOwnerToUserId(req.body.owner, req.context);
  if (req.body.owner !== undefined) updates.owner = resolvedOwner ?? "";
  if (req.body.datasourceId) updates.datasource = req.body.datasourceId;
  if (req.body.identifierType) updates.userIdType = req.body.identifierType;
  if (req.body.query) updates.sql = req.body.query;
  if (req.body.timing !== undefined) updates.timing = req.body.timing;
  if (req.body.nullLabel !== undefined) updates.nullLabel = req.body.nullLabel;
  if (req.body.precompute !== undefined) {
    updates.precompute = req.body.precompute;
  }
  if (req.body.projects) updates.projects = req.body.projects;
  if (req.body.managedBy !== undefined) {
    updates.managedBy = req.body.managedBy;
  }
  updates.dateUpdated = new Date();

  await validateDimensionBeforeSave(
    req.context,
    datasourceDoc,
    { ...dimension, ...updates },
    dimension,
  );

  const updatedDimension = { ...dimension, ...updates };
  if (
    updatedDimension.precompute &&
    (!dimension.precompute ||
      updatedDimension.datasource !== dimension.datasource ||
      updatedDimension.userIdType !== dimension.userIdType)
  ) {
    await assertDimensionPrecomputeAllowed(
      req.context,
      datasourceDoc,
      updatedDimension,
    );
  }

  await updateDimensionModel(req.context, dimension, updates);

  return {
    dimension: await resolveOwnerEmail(
      toDimensionApiInterface(updatedDimension),
      req.context,
    ),
  };
});
