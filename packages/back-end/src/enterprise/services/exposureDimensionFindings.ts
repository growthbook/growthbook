import { isEqual } from "lodash";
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
 * A stored analysis that succeeded is what the results page shows, so the
 * findings are read from it. Any other dimension is computed here and not
 * saved: a second writer could store the same analysis twice. Never throws, so
 * the caller always goes on to complete the document.
 */
export async function computeMissingDimensionFindingsForExposureDimensions(
  context: ReqContext | ApiReqContext,
  findingsId: string,
): Promise<void> {
  let snapshotId = "";
  let dimensionIds: string[] = [];
  try {
    const doc = await context.models.dimensionFindings.getById(findingsId);
    if (!doc || doc.completedAt !== null) return;
    snapshotId = doc.snapshotId;
    dimensionIds = Object.keys(doc.dimensions).filter(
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

    const settingsFor = (dimensionId: string) => ({
      ...base.settings,
      dimensions: [dimensionId],
    });
    // Only a successful analysis is used. A request from the app can leave one
    // running or failed, and the findings do not wait for it.
    const storedAnalysis = (dimensionId: string) =>
      snapshot.analyses.find(
        (analysis) =>
          analysis.status === "success" &&
          isEqual(analysis.settings, settingsFor(dimensionId)),
      );
    const missing = dimensionIds.filter((id) => !storedAnalysis(id));
    const computed = missing.length
      ? (
          await analyzeExperimentResults({
            queryData: await getQueryMap(context, snapshot.queries),
            snapshotSettings: snapshot.settings,
            analysisSettings: missing.map(settingsFor),
            variationNames: getLatestPhaseVariations(experiment).map(
              (v) => v.name,
            ),
            metricMap,
          })
        ).results
      : [];

    for (const dimensionId of dimensionIds) {
      const stored = storedAnalysis(dimensionId);
      await publishDimensionFindingsForExposureDimension({
        context,
        snapshot,
        dimensionId,
        results: stored
          ? stored.results
          : (computed[missing.indexOf(dimensionId)]?.dimensions ?? []),
        overall,
        metricMap,
      });
    }
  } catch (e) {
    logger.error(
      { err: e, findingsId },
      "Failed to compute the missing exposure dimension findings of an update",
    );
    // A pending entry would show as skipped once the document is completed.
    // Entries that already succeeded are not changed.
    await Promise.allSettled(
      dimensionIds.map((dimensionId) =>
        context.models.dimensionFindings.markDimensionFindingsFailed(
          snapshotId,
          dimensionId,
          {
            breakdownSnapshotId: snapshotId,
            error: "The dimension findings could not be computed",
          },
        ),
      ),
    );
  }
}
