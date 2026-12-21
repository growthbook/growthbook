import { listVisualChangesetsValidator } from "shared/validators";
import {
  findVisualChangesetsByExperiment,
  toVisualChangesetApiInterface,
} from "back-end/src/models/VisualChangesetModel";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { createApiRequestHandler } from "back-end/src/util/handler";

export const listVisualChangesets = createApiRequestHandler(
  listVisualChangesetsValidator,
)(async (req) => {
  if (!(await getExperimentById(req.context, req.params.id))) {
    return req.context.throwNotFoundError("Could not find experiment");
  }
  const visualChangesets = await findVisualChangesetsByExperiment(
    req.params.id,
    req.organization.id,
  );

  return {
    visualChangesets: visualChangesets.map((visualChangeset) =>
      toVisualChangesetApiInterface(visualChangeset),
    ),
  };
});
