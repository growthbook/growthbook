import { ReqContext } from "back-end/types/request";
import { removeProjectFromDatasources } from "back-end/src/models/DataSourceModel";
import { removeProjectFromMetrics } from "back-end/src/models/MetricModel";
import { removeProjectFromDimensions } from "back-end/src/models/DimensionModel";
import { removeProjectFromFeatures } from "back-end/src/models/FeatureModel";
import { removeProjectFromExperiments } from "back-end/src/models/ExperimentModel";
import { removeProjectFromSlackIntegration } from "back-end/src/models/SlackIntegrationModel";

/**
 * Remove all references to a project from multi-project resources and
 * org-level settings without deleting the resources themselves. The resources
 * survive and fall back to "All Projects".
 *
 * Set `includeResourceReferences: false` when the caller has already deleted
 * the project's resources — then only org-level references (roles, saved
 * groups, etc.) need cleanup, and any resource that survived a failed delete
 * keeps its project scoping instead of being promoted to "All Projects".
 * Populations are cleaned up even then, except one only in this project, which
 * keeps it for the same reason.
 *
 * Returns labels of resource groups that failed to clean up so callers can
 * report partial failures.
 */
export async function cleanupProjectReferences(
  context: ReqContext,
  projectId: string,
  {
    includeResourceReferences = true,
  }: { includeResourceReferences?: boolean } = {},
): Promise<string[]> {
  const failed: string[] = [];

  const resourceSteps: [string, () => Promise<unknown>][] = [
    [
      "data sources",
      () => removeProjectFromDatasources(projectId, context.org.id),
    ],
    ["metrics", () => removeProjectFromMetrics(projectId, context.org.id)],
    [
      "dimensions",
      () => removeProjectFromDimensions(projectId, context.org.id),
    ],
    ["features", () => removeProjectFromFeatures(context, projectId)],
    ["experiments", () => removeProjectFromExperiments(context, projectId)],
    [
      "Slack integrations",
      () =>
        removeProjectFromSlackIntegration({
          organizationId: context.org.id,
          projectId,
        }),
    ],
  ];

  const orgSettingsSteps: [string, () => Promise<unknown>][] = [
    [
      "saved groups",
      () => context.models.savedGroups.removeProjectIdFromAllGroups(projectId),
    ],
    [
      "constants",
      () => context.models.constants.removeProjectIdFromAll(projectId),
    ],
    ["configs", () => context.models.configs.removeProjectIdFromAll(projectId)],
    [
      "populations",
      () =>
        context.models.populations.removeProjectIdFromAll(projectId, {
          skipIfOnlyProject: !includeResourceReferences,
        }),
    ],
  ];

  const steps = [
    ...(includeResourceReferences ? resourceSteps : []),
    ...orgSettingsSteps,
  ];

  for (const [label, run] of steps) {
    try {
      await run();
    } catch (e) {
      failed.push(label);
    }
  }

  return failed;
}
