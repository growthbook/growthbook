import {
  DEFAULT_DIMENSION_FINDINGS_SETTINGS,
  DimensionFindingsEntry,
  DimensionFindingsInterface,
  getDimensionFindingRows,
  getHealthSettings,
  getPendingDimensionFindingsEntry,
  isSafeDimensionFindingsKey,
} from "shared/enterprise";
import {
  ExperimentMetricInterface,
  isIsolatedDimension,
  quantileMetricType,
} from "shared/experiments";
import { PRECOMPUTED_DIMENSION_PREFIX } from "shared/constants";
import { getSnapshotAnalysis } from "shared/util";
import { ExperimentReportResultDimension } from "shared/types/report";
import { DifferenceType } from "shared/types/stats";
import {
  ExperimentSnapshotInterface,
  ExperimentSnapshotSettings,
} from "shared/types/experiment-snapshot";
import { MetricDefaults } from "shared/types/organization";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";
import { findSnapshotById } from "back-end/src/models/ExperimentSnapshotModel";
import { getMetricDefaultsForOrg } from "back-end/src/services/organizations";
import { logger } from "back-end/src/util/logger";

type Context = ReqContext | ApiReqContext;

// Warned about rather than capped: dropping rows would leave testsRun counting
// tests whose rows are gone, and a reader corrects p-values with that count.
const FINDINGS_ROW_WARN_THRESHOLD = 1000;

export type DimensionFindingRowsArgs = Parameters<
  typeof getDimensionFindingRows
>[0];

export function getDimensionFindingRowsArgs({
  differenceType,
  results,
  overall,
  settings,
  metricMap,
  metricDefaults,
  srmThreshold,
  fdrSome,
}: {
  differenceType: DifferenceType;
  results: ExperimentReportResultDimension[];
  overall: ExperimentReportResultDimension;
  settings: Pick<
    ExperimentSnapshotSettings,
    "variations" | "goalMetrics" | "secondaryMetrics" | "guardrailMetrics"
  >;
  metricMap: Map<string, ExperimentMetricInterface>;
  metricDefaults: MetricDefaults;
  srmThreshold: number;
  fdrSome: number;
}): DimensionFindingRowsArgs {
  const metricIds = [
    ...new Set([
      ...settings.goalMetrics,
      ...settings.secondaryMetrics,
      ...settings.guardrailMetrics,
    ]),
  ];

  const quantileMetricIds = metricIds.filter((id) => {
    const metric = metricMap.get(id);
    return !!metric && !!quantileMetricType(metric);
  });

  // The same resolution hasEnoughData uses, so a value is tested here exactly
  // when the results table would call it enough data.
  const minSampleSizes = Object.fromEntries(
    metricIds.map((id) => [
      id,
      metricMap.get(id)?.minSampleSize ?? metricDefaults.minimumSampleSize ?? 0,
    ]),
  );

  return {
    differenceType,
    results,
    overall,
    // The analysis pairs results with variations by index, baseline first.
    variationIds: settings.variations.map((v) => v.id),
    metricIds,
    goalMetricIds: settings.goalMetrics,
    guardrailMetricIds: settings.guardrailMetrics,
    quantileMetricIds,
    minSampleSizes,
    srmThreshold,
    fdrSome,
  };
}

type DimensionFindingsTarget = {
  sourceSnapshotId: string;
  dimensionId: string;
};

function getDimensionFindingsTarget(
  context: Context,
  snapshot: ExperimentSnapshotInterface,
): DimensionFindingsTarget | null {
  const sourceSnapshotId = snapshot.sourceSnapshotId;
  if (!sourceSnapshotId) return null;

  // Only a breakdown this update planned may write. An on-demand analysis of a
  // pre-computed dimension also carries sourceSnapshotId, and its analysis
  // settings need not match the overall its rows would be compared against.
  if (snapshot.triggeredBy !== "dag") return null;

  if (!context.hasPremiumFeature("dimension-findings")) return null;

  // Not snapshot.dimension: that is free text and may carry a prefix.
  const dimensionId = snapshot.analyses[0]?.settings.dimensions[0];
  if (!dimensionId || !isSafeDimensionFindingsKey(dimensionId)) return null;

  return { sourceSnapshotId, dimensionId };
}

// The pre-computed exposure dimensions, which no breakdown snapshot computes:
// their findings come from the main snapshot's own analyses. A cluster
// experiment's are isolated at the sub-unit level and left out. Only planned
// for an update that has a DAG, whose cleanup node completes the findings.
export function getExposureDimensionIdsForFindings(
  settings: ExperimentSnapshotSettings,
): string[] {
  return (settings.dimensions ?? [])
    .map(({ id }) => id)
    .filter(
      (id) =>
        id.startsWith(PRECOMPUTED_DIMENSION_PREFIX) &&
        !isIsolatedDimension(settings, id),
    );
}

export type PlannedDimensionFindings = Pick<
  DimensionFindingsInterface,
  | "id"
  | "experiment"
  | "phase"
  | "snapshotId"
  | "completedAt"
  | "settings"
  | "dimensions"
>;

/**
 * The findings document an update will store, or null when it gets none. The
 * ID is set here so that the update's DAG can name the document before it is
 * stored.
 */
export function planDimensionFindingsForUpdate({
  context,
  experimentId,
  snapshot,
  dimensionIds,
}: {
  context: Context;
  experimentId: string;
  snapshot: Pick<ExperimentSnapshotInterface, "id" | "phase"> &
    Partial<Pick<ExperimentSnapshotInterface, "analyses">>;
  dimensionIds: string[];
}): PlannedDimensionFindings | null {
  // Checked first: the model throws synchronously without the feature.
  if (!context.hasPremiumFeature("dimension-findings")) return null;

  const differenceType =
    snapshot.analyses?.[0]?.settings.differenceType ?? "relative";
  if (differenceType !== "relative") return null;

  const safeDimensionIds = dimensionIds.filter((id) =>
    isSafeDimensionFindingsKey(id),
  );
  if (safeDimensionIds.length !== dimensionIds.length) {
    logger.info(
      {
        experimentId,
        skipped: dimensionIds.filter((id) => !isSafeDimensionFindingsKey(id)),
      },
      "Leaving dimensions that cannot key a findings document out of the update",
    );
  }
  if (!safeDimensionIds.length) return null;

  const dimensions: Record<string, DimensionFindingsEntry> = Object.fromEntries(
    safeDimensionIds.map((id) => [id, getPendingDimensionFindingsEntry()]),
  );

  return {
    id: context.models.dimensionFindings.generateId(),
    experiment: experimentId,
    phase: snapshot.phase,
    snapshotId: snapshot.id,
    // Set when the update stops producing entries; see markComplete.
    completedAt: null,
    settings: DEFAULT_DIMENSION_FINDINGS_SETTINGS,
    dimensions,
  };
}

export async function createDimensionFindingsForUpdate(
  context: Context,
  findings: PlannedDimensionFindings,
): Promise<void> {
  try {
    await context.models.dimensionFindings.create(findings);
  } catch (e) {
    // No document means the update was not checked for dimension findings, which must not
    // stop it from queueing its breakdowns.
    logger.error(
      {
        err: e,
        experimentId: findings.experiment,
        snapshotId: findings.snapshotId,
      },
      "Failed to create the dimension findings of an Overall Results update",
    );
  }
}

export async function writeDimensionFindingsForBreakdown({
  context,
  snapshot,
  metricMap,
}: {
  context: Context;
  snapshot: ExperimentSnapshotInterface;
  metricMap: Map<string, ExperimentMetricInterface>;
}): Promise<void> {
  const target = getDimensionFindingsTarget(context, snapshot);
  if (!target) return;
  const { sourceSnapshotId, dimensionId } = target;

  // Cheaper than loading the main snapshot, so it gates that load.
  const doc =
    await context.models.dimensionFindings.getBySnapshotId(sourceSnapshotId);
  if (!doc) {
    // Normal when the update planned no document; worth a trace because an
    // unreadable document looks the same from here.
    logger.debug(
      { snapshotId: snapshot.id, sourceSnapshotId, dimensionId },
      "No dimension findings document for a planned breakdown",
    );
    return;
  }
  if (!Object.prototype.hasOwnProperty.call(doc.dimensions, dimensionId)) {
    return;
  }

  try {
    const analysis = getSnapshotAnalysis(snapshot);
    const results = analysis?.results ?? null;
    const mainSnapshot = await findSnapshotById(context, sourceSnapshotId);
    const overall = mainSnapshot
      ? (getSnapshotAnalysis(mainSnapshot)?.results[0] ?? null)
      : null;

    if (!results || !overall) {
      await context.models.dimensionFindings.markDimensionFindingsFailed(
        sourceSnapshotId,
        dimensionId,
        {
          breakdownSnapshotId: snapshot.id,
          error: results
            ? "The Overall Results of this update could not be read"
            : "The results of this breakdown could not be read",
        },
      );
      return;
    }

    // getDimensionFindingRows only combines relative lifts. Fail the dimension
    // rather than let it throw out of the worker.
    const differenceType = analysis?.settings.differenceType ?? "relative";
    if (differenceType !== "relative") {
      await context.models.dimensionFindings.markDimensionFindingsFailed(
        sourceSnapshotId,
        dimensionId,
        {
          breakdownSnapshotId: snapshot.id,
          error: `Dimension findings need a relative analysis, not ${differenceType}`,
        },
      );
      return;
    }

    const { testsRun, testsByMetric, findings } = getDimensionFindingRows(
      getDimensionFindingRowsArgs({
        differenceType,
        results,
        overall,
        settings: snapshot.settings,
        metricMap,
        metricDefaults: getMetricDefaultsForOrg(context),
        srmThreshold: getHealthSettings(context.org.settings).srmThreshold,
        // The stored setting, not the constant: a reader corrects the p-values
        // of every dimension with the document's own fdrSome.
        fdrSome: doc.settings.fdrSome,
      }),
    );

    if (findings.length > FINDINGS_ROW_WARN_THRESHOLD) {
      logger.warn(
        { snapshotId: snapshot.id, dimensionId, rows: findings.length },
        "A dimension stored an unusually large number of findings rows",
      );
    }

    await context.models.dimensionFindings.prepareDimensionFindingsEntry(
      sourceSnapshotId,
      dimensionId,
      {
        // The breakdown's own snapshot, which is a new one on a retry.
        snapshotId: snapshot.id,
        testsRun,
        testsByMetric,
        findings,
      },
    );
  } catch (e) {
    logger.error(
      { err: e, snapshotId: snapshot.id, dimensionId },
      "Failed to compute dimension findings",
    );
    await context.models.dimensionFindings.markDimensionFindingsFailed(
      sourceSnapshotId,
      dimensionId,
      {
        breakdownSnapshotId: snapshot.id,
        error: "The dimension findings could not be computed",
      },
    );
  }
}

/**
 * Stores what a breakdown found, or records why it found nothing. Runs before
 * the breakdown claims its snapshot, so the rows are durable before the update
 * can be observed as finished; `promoteDimensionFindingsForBreakdown` makes
 * them visible once the claim is won.
 */
export async function recordDimensionFindingsForBreakdown({
  context,
  snapshot,
  metricMap,
  status,
  error,
  cancelled,
}: {
  context: Context;
  snapshot: ExperimentSnapshotInterface;
  metricMap: Map<string, ExperimentMetricInterface>;
  status: ExperimentSnapshotInterface["status"] | undefined;
  error?: string;
  cancelled: boolean;
}): Promise<void> {
  if (status === "success") {
    await writeDimensionFindingsForBreakdown({ context, snapshot, metricMap });
    return;
  }
  if (status !== "error") return;
  await markDimensionFindingsFailedForBreakdown({
    context,
    snapshot,
    // A cancelled breakdown arrives here with a blank error.
    error:
      error ||
      (cancelled ? "The breakdown was cancelled" : "The breakdown failed"),
  });
}

export async function promoteDimensionFindingsForBreakdown({
  context,
  snapshot,
}: {
  context: Context;
  snapshot: ExperimentSnapshotInterface;
}): Promise<void> {
  const target = getDimensionFindingsTarget(context, snapshot);
  if (!target) return;

  await context.models.dimensionFindings.promoteDimensionFindingsEntry(
    target.sourceSnapshotId,
    target.dimensionId,
    snapshot.id,
  );
}

export async function markDimensionFindingsFailedForBreakdown({
  context,
  snapshot,
  error,
}: {
  context: Context;
  snapshot: ExperimentSnapshotInterface;
  error: string;
}): Promise<void> {
  const target = getDimensionFindingsTarget(context, snapshot);
  if (!target) return;

  // The model's filter already refuses an unplanned dimension and one that is
  // already done, so the document does not need to be read first.
  await context.models.dimensionFindings.markDimensionFindingsFailed(
    target.sourceSnapshotId,
    target.dimensionId,
    { breakdownSnapshotId: snapshot.id, error },
  );
}

/**
 * Stores and publishes what one pre-computed exposure dimension found, from
 * its relative analysis on the main snapshot. No breakdown snapshot computes
 * it, so there is no claim to wait for and the main snapshot's ID stands in
 * for the breakdown's. An entry this never writes stays pending, which a
 * completed document reports as skipped.
 */
export async function publishDimensionFindingsForExposureDimension({
  context,
  snapshot,
  dimensionId,
  results,
  overall,
  metricMap,
}: {
  context: Context;
  snapshot: ExperimentSnapshotInterface;
  dimensionId: string;
  results: ExperimentReportResultDimension[];
  overall: ExperimentReportResultDimension;
  metricMap: Map<string, ExperimentMetricInterface>;
}): Promise<void> {
  // A unit dimension's entry belongs to its breakdown
  if (!dimensionId.startsWith(PRECOMPUTED_DIMENSION_PREFIX)) return;
  if (!context.hasPremiumFeature("dimension-findings")) return;

  const doc = await context.models.dimensionFindings.getBySnapshotId(
    snapshot.id,
  );
  if (doc?.dimensions[dimensionId]?.status !== "pending") return;

  try {
    const { testsRun, testsByMetric, findings } = getDimensionFindingRows(
      getDimensionFindingRowsArgs({
        differenceType: "relative",
        results,
        overall,
        settings: snapshot.settings,
        metricMap,
        metricDefaults: getMetricDefaultsForOrg(context),
        srmThreshold: getHealthSettings(context.org.settings).srmThreshold,
        fdrSome: doc.settings.fdrSome,
      }),
    );

    await context.models.dimensionFindings.prepareDimensionFindingsEntry(
      snapshot.id,
      dimensionId,
      { snapshotId: snapshot.id, testsRun, testsByMetric, findings },
    );
    await context.models.dimensionFindings.promoteDimensionFindingsEntry(
      snapshot.id,
      dimensionId,
      snapshot.id,
    );
  } catch (e) {
    logger.error(
      { err: e, snapshotId: snapshot.id, dimensionId },
      "Failed to compute dimension findings",
    );
    await context.models.dimensionFindings.markDimensionFindingsFailed(
      snapshot.id,
      dimensionId,
      {
        breakdownSnapshotId: snapshot.id,
        error: "The dimension findings could not be computed",
      },
    );
  }
}
