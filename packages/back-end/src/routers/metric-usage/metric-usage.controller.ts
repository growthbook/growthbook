import type { Response } from "express";
import { MetricUsageSummary } from "shared/types/metric";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { getContextFromReq } from "back-end/src/services/organizations";
import { getExperimentMetricRefs } from "back-end/src/models/ExperimentModel";
import { getMetricUsageFromExperiments } from "back-end/src/services/metricUsage";

// Usage of every metric referenced by an experiment the viewer can read.
// Unused metrics are omitted.
export const getMetricUsageSummaries = async (
  req: AuthRequest,
  res: Response<{ status: 200; metricUsage: MetricUsageSummary[] }>,
) => {
  const context = getContextFromReq(req);

  const [experiments, metricGroups] = await Promise.all([
    getExperimentMetricRefs(context),
    context.models.metricGroups.getAll(),
  ]);
  const usage = getMetricUsageFromExperiments(experiments, metricGroups);

  res.status(200).json({
    status: 200,
    metricUsage: [...usage].map(([metricId, { usageCount, lastUsed }]) => ({
      metricId,
      usageCount,
      lastUsed: lastUsed ? lastUsed.toISOString() : null,
    })),
  });
};
