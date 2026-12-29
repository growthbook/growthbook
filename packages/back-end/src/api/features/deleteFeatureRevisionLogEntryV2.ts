import { deleteFeatureRevisionLogEntryV2Validator } from "shared/validators";
import { NotFoundError } from "back-end/src/util/errors";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { getFeature } from "back-end/src/models/FeatureModel";
import { deleteFeatureRevisionComment } from "back-end/src/services/featureRevisionEvents";

export const deleteFeatureRevisionLogEntryV2 = createApiRequestHandler(
  deleteFeatureRevisionLogEntryV2Validator,
)(async (req) => {
  const feature = await getFeature(req.context, req.params.id);
  if (!feature) throw new NotFoundError("Could not find feature");

  // Author-of-entry is enforced by the model's canDelete; the model also
  // verifies the entry belongs to the feature+version in the URL.
  await deleteFeatureRevisionComment(req.context, feature, {
    logId: req.params.logId,
    version: req.params.version,
  });

  return { status: 200 as const };
});
