import { getVisualChangesetValidator } from "shared/validators";
import {
  findVisualChangesetById,
  toVisualChangesetApiInterface,
} from "back-end/src/models/VisualChangesetModel";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { resolveChangesetOwner } from "back-end/src/services/changesetOwner";
import { NotFoundError } from "back-end/src/util/errors";

export const getVisualChangeset = createApiRequestHandler(
  getVisualChangesetValidator,
)(async (req) => {
  const { organization } = req;
  const { includeExperiment = 0 } = req.query;

  const visualChangeset = await findVisualChangesetById(
    req.params.id,
    organization.id,
  );

  // A changeset whose owner the caller can't read is as missing as no changeset
  const owner =
    visualChangeset &&
    (await resolveChangesetOwner(req.context, visualChangeset));
  if (!visualChangeset || !owner) {
    throw new NotFoundError("Could not find visualChangeset with given ID");
  }

  const experiment =
    includeExperiment > 0 ? await owner.toEditorExperiment() : null;

  return {
    visualChangeset: toVisualChangesetApiInterface(visualChangeset),
    ...(experiment ? { experiment } : {}),
  };
});
