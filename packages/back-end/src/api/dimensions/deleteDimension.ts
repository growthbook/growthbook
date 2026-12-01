import { deleteDimensionValidator } from "shared/validators";
import { createApiRequestHandler } from "back-end/src/util/handler";
import {
  findDimensionById,
  hasDimensionDatasourceAccess,
  deleteDimensionById,
} from "back-end/src/models/DimensionModel";
import { NotFoundError } from "back-end/src/util/errors";

export const deleteDimension = createApiRequestHandler(
  deleteDimensionValidator,
)(async (req) => {
  const organization = req.organization.id;
  const dimension = await findDimensionById(req.params.id, organization);

  if (
    !dimension ||
    !(await hasDimensionDatasourceAccess(req.context, dimension))
  ) {
    throw new NotFoundError("Could not find dimension with that id");
  }
  if (!req.context.permissions.canDeleteDimension(dimension)) {
    req.context.permissions.throwPermissionError();
  }

  await deleteDimensionById(req.context, dimension);

  return {
    deletedId: dimension.id,
  };
});
