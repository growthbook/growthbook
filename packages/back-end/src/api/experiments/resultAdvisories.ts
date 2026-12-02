import {
  AdjustmentImpactArgs,
  Advisory,
  byAdvisorySeverity,
  ExperimentMetricInterface,
  getAdjustmentApiName,
  getAdvisoryKind,
  getMetricAdvisories,
  renderAdvisoryMessage,
  toMetricResultsList,
} from "shared/experiments";
import { ApiAdvisory, MAX_RESULT_ADVISORIES } from "shared/validators";
import { SnapshotMetric } from "shared/types/experiment-snapshot";
import { ExperimentReportResultDimension } from "shared/types/report";

// Absent or non-finite numbers are left out rather than reported as zero.
function finiteOnly(numbers: Record<string, number | null | undefined>) {
  return Object.fromEntries(
    Object.entries(numbers).filter((entry) => Number.isFinite(entry[1])),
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

// What each advisory type reports as evidence: everything its message states.
// Exhaustive, so a new type fails to type-check here until it has a case.
function toApiEvidence(advisory: Advisory): ApiAdvisory["evidence"] {
  switch (advisory.type) {
    case "metric-adjustment-impact": {
      const { impact, displayed, withoutAdjustment } = advisory.evidence;
      return {
        adjustment: getAdjustmentApiName(impact.field),
        displayed: toEvidenceResult(displayed),
        withoutAdjustment: toEvidenceResult(withoutAdjustment),
        ...finiteOnly({
          relativeChange: impact.relativeChange,
          standardErrorShift: impact.standardErrorShift,
        }),
        signFlipped: impact.signFlipped,
        significanceChanged: impact.significanceChanged,
      };
    }
    default:
      return advisory.type satisfies never;
  }
}

/**
 * The advisories for a snapshot's analysis, most severe first and capped.
 * Undefined when there are no results, so that "none fired" ([]) stays
 * distinct from "nothing to check".
 */
export function getResultAdvisories({
  results,
  isDimensionBreakdown,
  metricMap,
  variations,
  ...adjustmentImpactArgs
}: {
  results: Pick<ExperimentReportResultDimension, "name" | "variations">[];
  // The overall result is named "All", which is not a dimension value.
  isDimensionBreakdown: boolean;
  metricMap: Map<string, ExperimentMetricInterface>;
  // In the order of the results' variations.
  variations: { id: string; name: string }[];
} & Omit<AdjustmentImpactArgs, "baselineIndex" | "settings">):
  | ApiAdvisory[]
  | undefined {
  if (!results.length) return undefined;

  const entries = results.flatMap((result) => {
    const metrics = toMetricResultsList(result.variations, metricMap);
    const dimensionValue = isDimensionBreakdown ? result.name : undefined;
    return getMetricAdvisories({
      ...adjustmentImpactArgs,
      metrics,
      baselineIndex: 0,
    }).flatMap((advisories, i) =>
      advisories.flatMap((advisory) => {
        const variation = variations[advisory.subject.variationIndex];
        if (!variation) return [];
        return [
          { advisory, variation, metric: metrics[i].metric, dimensionValue },
        ];
      }),
    );
  });

  return entries
    .sort((a, b) => byAdvisorySeverity(a.advisory, b.advisory))
    .slice(0, MAX_RESULT_ADVISORIES)
    .map(({ advisory, variation, metric, dimensionValue }) =>
      toApiAdvisory(advisory, {
        variation,
        metricName: metric.name,
        dimensionValue,
        differenceType: adjustmentImpactArgs.differenceType,
      }),
    );
}

function toApiAdvisory(
  advisory: Advisory,
  {
    variation,
    metricName,
    dimensionValue,
    differenceType,
  }: {
    variation: { id: string; name: string };
    metricName: string;
    dimensionValue: string | undefined;
    differenceType: AdjustmentImpactArgs["differenceType"];
  },
): ApiAdvisory {
  return {
    type: advisory.type,
    kind: getAdvisoryKind(advisory),
    message: renderAdvisoryMessage(advisory, {
      metricName,
      variationName: variation.name,
      dimensionValue,
      differenceType,
    }),
    subject: {
      metricId: advisory.subject.metricId,
      variationId: variation.id,
      ...(dimensionValue !== undefined ? { dimensionValue } : null),
    },
    evidence: toApiEvidence(advisory),
  };
}
