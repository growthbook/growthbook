import {
  AdjustmentImpactArgs,
  bySeverity,
  ExperimentMetricInterface,
  formatAdjustmentChange,
  formatAdjustmentQualifiers,
  getAdjustmentApiName,
  getAdjustmentImpactsByVariation,
  toMetricResultsList,
  VariationAdjustmentImpact,
} from "shared/experiments";
import { getSnapshotAnalysis } from "shared/util";
import { ApiAdvisory, MAX_API_ADVISORIES, Variation } from "shared/validators";
import { DifferenceType } from "shared/types/stats";
import {
  ExperimentSnapshotInterface,
  ExperimentSnapshotSettings,
  SnapshotMetric,
} from "shared/types/experiment-snapshot";
import { ExperimentInterface } from "shared/types/experiment";
import { ExperimentReportResultDimension } from "shared/types/report";
import { ReqContext } from "back-end/types/request";
import { logger } from "back-end/src/util/logger";
import { getMetricResultStatusSettings } from "back-end/src/services/organizations";
import {
  getPhaseVariationsInSnapshotOrder,
  safeFloatOrNull,
} from "back-end/src/services/experiments";

interface SnapshotAdvisoryArgs
  extends Omit<AdjustmentImpactArgs, "baselineIndex" | "settings"> {
  results: Pick<ExperimentReportResultDimension, "name" | "variations">[];
  // The overall result is named "All", which is not a dimension value.
  isDimensionBreakdown: boolean;
  metricMap: Map<string, ExperimentMetricInterface>;
  metricRoles: MetricRoles;
  // The variation each of the results' variations belongs to; null for one
  // that has since been removed, which gets no advisories.
  variations: (Pick<Variation, "id" | "name"> | null)[];
}

// Absent or non-finite numbers are left out rather than reported as zero. The
// rest are rounded the way the results they describe are.
function finiteOnly(numbers: Record<string, number | null | undefined>) {
  return Object.fromEntries(
    Object.entries(numbers).flatMap(([key, value]) => {
      const safe = safeFloatOrNull(value ?? undefined);
      return safe === null ? [] : [[key, safe]];
    }),
  );
}

// The `Adjusted` values are corrected for multiple testing, and are the ones
// significance is judged on when a correction is on.
function toEvidenceResult(stats: SnapshotMetric) {
  return finiteOnly({
    percentChange: stats.expected,
    ciLow: stats.ci?.[0],
    ciHigh: stats.ci?.[1],
    pValue: stats.pValue,
    pValueAdjusted: stats.pValueAdjusted,
    ciLowAdjusted: stats.ciAdjusted?.[0],
    ciHighAdjusted: stats.ciAdjusted?.[1],
    chanceToBeatControl: stats.chanceToWin,
  });
}

function formatEffect(
  effect: number | undefined,
  differenceType: DifferenceType,
  extraDigits: number,
): string {
  if (effect === undefined || !Number.isFinite(effect)) return "no estimate";
  const text =
    differenceType === "relative"
      ? (effect * 100).toFixed(1 + extraDigits)
      : // Never in exponent form.
        effect.toLocaleString("en-US", {
          maximumSignificantDigits: 3 + extraDigits,
          useGrouping: false,
        });
  const unit = differenceType === "relative" ? "%" : "";
  if (Number(text) === 0) return `${text.replace("-", "")}${unit}`;
  return `${text.startsWith("-") ? "" : "+"}${text}${unit}`;
}

const MAX_EXTRA_EFFECT_DIGITS = 3;

// Two effects at the same precision: the fewest digits at which they read
// differently and neither reads as zero when it is not. Without this a sign
// flip between two small effects would read "0.0%" on both sides.
function formatEffectPair(
  effects: [number | undefined, number | undefined],
  differenceType: DifferenceType,
): [string, string] {
  const format = (extraDigits: number): [string, string] => [
    formatEffect(effects[0], differenceType, extraDigits),
    formatEffect(effects[1], differenceType, extraDigits),
  ];
  for (
    let extraDigits = 0;
    extraDigits < MAX_EXTRA_EFFECT_DIGITS;
    extraDigits++
  ) {
    const texts = format(extraDigits);
    const hidesEffect = effects.some(
      (effect, i) => !!effect && Number.parseFloat(texts[i]) === 0,
    );
    if (texts[0] !== texts[1] && !hidesEffect) return texts;
  }
  return format(MAX_EXTRA_EFFECT_DIGITS);
}

type MetricRoles = Pick<
  ExperimentSnapshotSettings,
  "goalMetrics" | "guardrailMetrics"
>;

// Goal metrics come before guardrails, and guardrails before everything else.
function getMetricRoleRank(metricId: string, roles: MetricRoles): number {
  if (roles.goalMetrics.includes(metricId)) return 0;
  if (roles.guardrailMetrics.includes(metricId)) return 1;
  return 2;
}

// The one advisory type so far: an adjustment with a large effect on a
// metric's result for a variation. Its kind, message and evidence are all
// stated here, and the evidence is everything the message states.
function toAdjustmentImpactAdvisory(
  { metric, impact, adjusted, unadjusted }: VariationAdjustmentImpact,
  {
    variation,
    dimensionValue,
    differenceType,
  }: {
    variation: Pick<Variation, "id" | "name">;
    /** Set on a dimension breakdown. */
    dimensionValue: string | undefined;
    differenceType: DifferenceType;
  },
): ApiAdvisory {
  const where =
    dimensionValue === undefined
      ? ""
      : ` in dimension value "${dimensionValue}"`;
  const qualifiers = formatAdjustmentQualifiers(impact, " and ");
  const [withEffect, withoutEffect] = formatEffectPair(
    [adjusted.expected, unadjusted.expected],
    differenceType,
  );
  return {
    type: "metric-adjustment-impact",
    kind: "caution",
    message: `${impact.label} has a large effect on "${metric.name}" for "${variation.name}"${where}: ${withEffect} with it, ${withoutEffect} without. ${formatAdjustmentChange(impact)}${qualifiers ? ` (${qualifiers})` : ""}.`,
    subject: {
      metricId: metric.id,
      variationId: variation.id,
      ...(dimensionValue !== undefined ? { dimensionValue } : null),
    },
    evidence: {
      adjustment: getAdjustmentApiName(impact.field),
      displayed: toEvidenceResult(adjusted),
      withoutAdjustment: toEvidenceResult(unadjusted),
      ...finiteOnly({
        relativeChange: impact.relativeChange,
        standardErrorShift: impact.standardErrorShift,
      }),
      signFlipped: impact.signFlipped,
      significanceChanged: impact.significanceChanged,
    },
  };
}

/**
 * The advisories for an analysis's results, capped. Goal metrics come first,
 * then guardrails, then the rest, and the most severe first within each.
 * Undefined when there are no results, so that "none fired" ([]) stays
 * distinct from "nothing to check".
 */
export function computeSnapshotAdvisories({
  results,
  isDimensionBreakdown,
  metricMap,
  metricRoles,
  variations,
  ...adjustmentImpactArgs
}: SnapshotAdvisoryArgs): ApiAdvisory[] | undefined {
  if (!results.length) return undefined;

  return results
    .flatMap((result) => {
      const dimensionValue = isDimensionBreakdown ? result.name : undefined;
      return getAdjustmentImpactsByVariation({
        ...adjustmentImpactArgs,
        metrics: toMetricResultsList(result.variations, metricMap),
        baselineIndex: 0,
      })
        .flat()
        .flatMap((entry) => {
          const variation = variations[entry.variationIndex];
          if (entry.impact.effectSize !== "large" || !variation) return [];
          return [{ entry, variation, dimensionValue }];
        });
    })
    .sort(
      (a, b) =>
        getMetricRoleRank(a.entry.metric.id, metricRoles) -
          getMetricRoleRank(b.entry.metric.id, metricRoles) ||
        bySeverity(a.entry.impact, b.entry.impact),
    )
    .slice(0, MAX_API_ADVISORIES)
    .map(({ entry, variation, dimensionValue }) =>
      toAdjustmentImpactAdvisory(entry, {
        variation,
        dimensionValue,
        differenceType: adjustmentImpactArgs.differenceType,
      }),
    );
}

/**
 * The advisories for a snapshot's default analysis. Advisories are an addition
 * to the results, so a failure to compute them is logged and leaves them out
 * rather than failing the request.
 */
export async function getSnapshotAdvisories({
  context,
  experiment,
  snapshot,
  metricMap,
}: {
  context: ReqContext;
  experiment: ExperimentInterface;
  snapshot: ExperimentSnapshotInterface;
  metricMap: Map<string, ExperimentMetricInterface>;
}): Promise<ApiAdvisory[] | undefined> {
  try {
    const analysis = getSnapshotAnalysis(snapshot);
    if (!analysis) return undefined;
    return computeSnapshotAdvisories({
      results: analysis.results,
      isDimensionBreakdown: !!snapshot.dimension,
      metricMap,
      metricRoles: snapshot.settings,
      variations: getPhaseVariationsInSnapshotOrder(experiment, snapshot),
      ...(await getMetricResultStatusSettings(
        context,
        experiment.project,
        analysis.settings,
      )),
    });
  } catch (e) {
    logger.warn(e, "Failed to compute result advisories");
    return undefined;
  }
}
