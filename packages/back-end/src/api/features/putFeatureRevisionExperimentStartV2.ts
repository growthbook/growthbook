import { putFeatureRevisionExperimentStartV2Validator } from "shared/validators";
import { toApiRevisionV2 } from "back-end/src/services/features";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { setExperimentStartOnPublish } from "back-end/src/services/experimentStartsOnPublish";

export const putFeatureRevisionExperimentStartV2 = createApiRequestHandler(
  putFeatureRevisionExperimentStartV2Validator,
)(async (req) => {
  const { revision } = await setExperimentStartOnPublish(req.context, {
    featureId: req.params.id,
    version: req.params.version,
    experimentId: req.params.experimentId,
    start: true,
    skipChecklist: req.body.skipChecklist,
  });
  return { revision: toApiRevisionV2(revision) };
});
