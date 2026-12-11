import {
  expandDerivedMetricsInMap,
  getLatestPhaseVariations,
} from "shared/experiments";
import { PRECOMPUTED_DIMENSION_PREFIX } from "shared/constants";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";
import { publishDimensionFindingsForExposureDimension } from "back-end/src/enterprise/services/dimensionFindings";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { findSnapshotById } from "back-end/src/models/ExperimentSnapshotModel";
import { getFactTableMap } from "back-end/src/models/FactTableModel";
import { getMetricMap } from "back-end/src/models/MetricModel";
import { getQueryMap } from "back-end/src/queryRunners/QueryExecutor";
import { getTimeSeriesBaseAnalysis } from "back-end/src/services/experimentDimensionTimeSeries";
import { analyzeExperimentResults } from "back-end/src/services/stats";
import { logger } from "back-end/src/util/logger";

/**
 * Publishes the exposure dimensions the analysis pass has not written yet. The
 * update does not wait for that pass, so with no breakdown to wait for, the
 * document can come up for completion while the pass is still running.
 *
 * The analyses are computed here and not saved: the pass stores them, and a
 * second writer could store the same analysis twice. Never throws, so the
 * caller always goes on to complete the document.
 */
export async function computeMissingDimensionFindingsForExposureDimensions(
  context: ReqContext | ApiReqContext,
  findingsId: string,
): Promise<void> {
  try {
    const doc = await context.models.dimensionFindings.getById(findingsId);
    if (!doc || doc.completedAt !== null) return;
    const dimensionIds = Object.keys(doc.dimensions).filter(
      (id) =>
        id.startsWith(PRECOMPUTED_DIMENSION_PREFIX) &&
        doc.dimensions[id].status === "pending",
    );
    if (!dimensionIds.length) return;

    const snapshot = await findSnapshotById(context, doc.snapshotId);
    // Left pending, which a completed document reports as skipped
    if (!snapshot || snapshot.status !== "success") return;
    const base = getTimeSeriesBaseAnalysis({ analyses: snapshot.analyses });
    const overall = base?.results[0];
    const experiment = await getExperimentById(context, snapshot.experiment);
    if (!base || !overall || !experiment) return;

    const metricMap = await getMetricMap(context);
    expandDerivedMetricsInMap({
      metricMap,
      factTableMap: await getFactTableMap(context),
      experiment,
      metricGroups: await context.models.metricGroups.getAll(),
    });

    const { results } = await analyzeExperimentResults({
      queryData: await getQueryMap(context, snapshot.queries),
      snapshotSettings: snapshot.settings,
      analysisSettings: dimensionIds.map((dimensionId) => ({
        ...base.settings,
        dimensions: [dimensionId],
      })),
      variationNames: getLatestPhaseVariations(experiment).map((v) => v.name),
      metricMap,
    });

    for (const [i, dimensionId] of dimensionIds.entries()) {
      await publishDimensionFindingsForExposureDimension({
        context,
        snapshot,
        dimensionId,
        results: results[i]?.dimensions ?? [],
        overall,
        metricMap,
      });
    }
  } catch (e) {
    logger.error(
      { err: e, findingsId },
      "Failed to compute the missing exposure dimension findings of an update",
    );
  }
}
