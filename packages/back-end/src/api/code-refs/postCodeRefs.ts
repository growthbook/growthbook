import { NO_ENVIRONMENT_BINDING } from "shared/permissions";
import { groupBy, values } from "lodash";
import { postCodeRefsValidator } from "shared/validators";
import { stringToBoolean } from "shared/util";
import { promiseAllChunks } from "back-end/src/util/promise";
import { createApiRequestHandler } from "back-end/src/util/handler";
import {
  getExistingFeaturesForRepoBranch,
  getFeatureKeysForRepoBranch,
  upsertFeatureCodeRefs,
} from "back-end/src/models/FeatureCodeRefs";
import { getFeatureProjectsByIds } from "back-end/src/models/FeatureModel";

export const postCodeRefs = createApiRequestHandler(postCodeRefsValidator)(
  async (req) => {
    const deleteMissing = stringToBoolean(req.query.deleteMissing?.toString());
    const { branch, repoName: repo } = req.body;
    const refsByFeature = groupBy(req.body.refs, "flagKey");

    const existingFeatures = await getExistingFeaturesForRepoBranch({
      repo,
      branch,
      organization: req.context.org,
    });

    const requestedFeatures = new Set(Object.keys(refsByFeature));

    const missingFeatures = deleteMissing
      ? existingFeatures.filter((feature) => !requestedFeatures.has(feature))
      : [];

    // Ignores read access, so a flag the caller can't see isn't taken as unknown.
    const featureProjects = await getFeatureProjectsByIds(req.context, [
      ...requestedFeatures,
      ...missingFeatures,
    ]);
    const { permissions } = req.context;
    // An unknown flag could later be created in any project.
    const canWriteUnknownFlags =
      permissions.canCreateFeature({}, NO_ENVIRONMENT_BINDING) ||
      permissions.getProjectsWithPermission("manageCodeRefs", []) === null;
    const canWrite = (featureId: string) =>
      featureProjects.has(featureId)
        ? permissions.canManageCodeRefs({
            project: featureProjects.get(featureId),
          })
        : canWriteUnknownFlags;

    if (![...requestedFeatures].every(canWrite)) {
      permissions.throwPermissionError();
    }
    // Flags the caller can't submit aren't known to be missing.
    const featuresToRemove = missingFeatures.filter(canWrite);

    if (deleteMissing) {
      // Remove references for features not in the request by setting empty refs
      await promiseAllChunks(
        featuresToRemove.map(
          (feature) => async () => {
            await upsertFeatureCodeRefs({
              feature,
              repo,
              branch,
              codeRefs: [], // Empty array will replace all existing refs
              organization: req.context.org,
            });
          },
          5,
        ),
      );
    }

    // Update references for features in the request
    await promiseAllChunks(
      values(refsByFeature).map(
        (refs) => async () => {
          await upsertFeatureCodeRefs({
            feature: refs[0].flagKey,
            repo,
            branch,
            codeRefs: refs,
            organization: req.context.org,
          });
        },
        5,
      ),
    );

    // Get all features that were updated (both added/updated and removed)
    const allAffectedFeatures = [...requestedFeatures, ...featuresToRemove];

    // Only fetch feature keys, not the full documents with all refs
    const featuresUpdated = await getFeatureKeysForRepoBranch({
      repo,
      branch,
      features: allAffectedFeatures,
      organization: req.context.org,
    });

    return {
      featuresUpdated,
    };
  },
);
