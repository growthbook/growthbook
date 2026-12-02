import type { AdvisoryKind } from "shared/validators";
import { DifferenceType } from "shared/types/stats";
import { SnapshotMetric } from "shared/types/experiment-snapshot";
import {
  AdjustmentImpact,
  AdjustmentImpactArgs,
  bySeverity,
  formatAdjustmentChange,
  formatAdjustmentQualifiers,
  getAdjustmentImpactsByVariation,
  MetricResults,
} from "./adjustment-impact";

// A finding about experiment results. The REST API and the results UI both
// start from these and each handles every type in an exhaustive switch, so a
// new member of `Advisory` fails to type-check until both have dealt with it.
// Internal: variations are identified by index because the variation ids are
// not known here.
export type MetricAdjustmentImpactAdvisory = {
  type: "metric-adjustment-impact";
  subject: { metricId: string; variationIndex: number };
  evidence: {
    impact: AdjustmentImpact;
    displayed: SnapshotMetric;
    withoutAdjustment: SnapshotMetric;
  };
};

export type Advisory = MetricAdjustmentImpactAdvisory;
export type AdvisoryType = Advisory["type"];

interface AdvisoryMessageContext {
  metricName: string;
  variationName: string;
  /** Set on a dimension breakdown. */
  dimensionValue?: string;
  differenceType: DifferenceType;
}

function formatLift(
  lift: number | undefined,
  differenceType: DifferenceType,
  extraDigits: number,
): string {
  if (lift === undefined || !Number.isFinite(lift)) return "no estimate";
  const text =
    differenceType === "relative"
      ? (lift * 100).toFixed(1 + extraDigits)
      : // Never in exponent form.
        lift.toLocaleString("en-US", {
          maximumSignificantDigits: 3 + extraDigits,
          useGrouping: false,
        });
  const unit = differenceType === "relative" ? "%" : "";
  if (Number(text) === 0) return `${text.replace("-", "")}${unit}`;
  return `${text.startsWith("-") ? "" : "+"}${text}${unit}`;
}

const MAX_EXTRA_LIFT_DIGITS = 3;

// Two lifts at the same precision: the fewest digits at which they read
// differently and neither reads as zero when it is not. Without this a sign
// flip between two small lifts would read "0.0%" on both sides.
function formatLiftPair(
  lifts: [number | undefined, number | undefined],
  differenceType: DifferenceType,
): [string, string] {
  const format = (extraDigits: number): [string, string] => [
    formatLift(lifts[0], differenceType, extraDigits),
    formatLift(lifts[1], differenceType, extraDigits),
  ];
  for (
    let extraDigits = 0;
    extraDigits < MAX_EXTRA_LIFT_DIGITS;
    extraDigits++
  ) {
    const texts = format(extraDigits);
    const hidesLift = lifts.some(
      (lift, i) => !!lift && Number.parseFloat(texts[i]) === 0,
    );
    if (texts[0] !== texts[1] && !hidesLift) return texts;
  }
  return format(MAX_EXTRA_LIFT_DIGITS);
}

// Keyed by type so that a new advisory type fails to type-check until it
// states its kind and how it reads.
const ADVISORY_REGISTRY: {
  [T in AdvisoryType]: {
    kind: AdvisoryKind;
    message: (
      advisory: Extract<Advisory, { type: T }>,
      context: AdvisoryMessageContext,
    ) => string;
  };
} = {
  "metric-adjustment-impact": {
    kind: "caution",
    message: (
      { evidence: { impact, displayed, withoutAdjustment } },
      { metricName, variationName, dimensionValue, differenceType },
    ) => {
      const where =
        dimensionValue === undefined
          ? ""
          : ` in dimension value "${dimensionValue}"`;
      const qualifiers = formatAdjustmentQualifiers(impact);
      const [withLift, withoutLift] = formatLiftPair(
        [displayed.expected, withoutAdjustment.expected],
        differenceType,
      );
      return `${impact.label} has a large effect on "${metricName}" for "${variationName}"${where}: ${withLift} with ${impact.label}, ${withoutLift} without. ${formatAdjustmentChange(impact)}${qualifiers ? ` (${qualifiers})` : ""}.`;
    },
  },
};

export function getAdvisoryKind(advisory: Advisory): AdvisoryKind {
  return ADVISORY_REGISTRY[advisory.type].kind;
}

export function renderAdvisoryMessage(
  advisory: Advisory,
  context: AdvisoryMessageContext,
): string {
  // The registry entry for `advisory.type` takes exactly that member.
  const { message } = ADVISORY_REGISTRY[advisory.type] as {
    message: (advisory: Advisory, context: AdvisoryMessageContext) => string;
  };
  return message(advisory, context);
}

// Most severe first. Only one type exists, so severity is the impact's; a
// new type must define how it ranks against the others.
export function byAdvisorySeverity(a: Advisory, b: Advisory): number {
  return bySeverity(a.evidence.impact, b.evidence.impact);
}

// One advisory per variation and adjustment whose effect is large, ordered by
// adjustment and then variation.
function getMetricAdjustmentAdvisories({
  metrics,
  ...args
}: AdjustmentImpactArgs & {
  metrics: MetricResults[];
}): MetricAdjustmentImpactAdvisory[][] {
  return getAdjustmentImpactsByVariation({ metrics, ...args }).map(
    (entries, i) =>
      entries
        .filter(({ impact }) => impact.effectSize === "large")
        .map(({ impact, variationIndex, adjusted, unadjusted }) => ({
          type: "metric-adjustment-impact",
          subject: { metricId: metrics[i].metric.id, variationIndex },
          evidence: {
            impact,
            displayed: adjusted,
            withoutAdjustment: unadjusted,
          },
        })),
  );
}

/** For each metric, every advisory about its results. */
export function getMetricAdvisories(
  args: AdjustmentImpactArgs & { metrics: MetricResults[] },
): Advisory[][] {
  return getMetricAdjustmentAdvisories(args);
}
