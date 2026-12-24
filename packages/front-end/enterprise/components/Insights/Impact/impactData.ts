import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import { getSnapshotAnalysis } from "shared/util";
import { getDateGranularity, getEffectiveMetricValue } from "shared/enterprise";
import {
  ExplorationConfig,
  ProductAnalyticsExploration,
} from "shared/validators";
import {
  getStandardErrorFromLargestSample,
  jamesSteinAdjustment,
} from "@/components/HomePage/ExperimentImpact/JamesSteinAdjustment";
import { getExperimentResultDate } from "@/enterprise/components/Dashboards/DashboardEditor/DashboardBlock/completedExperimentsData";

export const DAYS_PER_YEAR = 365;
const DAY_MS = 24 * 60 * 60 * 1000;
// Below this many experiments, James-Stein shrinkage is too noisy to apply
const MIN_EXPERIMENTS_TO_DEBIAS = 5;

export type ImpactResult = "won" | "lost" | "other";

export type ExperimentImpactRow = {
  id: string;
  name: string;
  project: string;
  result: ImpactResult;
  startDate: Date | null;
  endDate: Date | null;
  // Key variation: the shipped winner, or the worst loser
  dailyImpact: number | null;
  dailyImpactSE: number | null;
  relativeLift: number | null;
  // Value to the program, positive when good: the gain for winners, the avoided loss for losers
  annualValue: number | null;
  missingScaledImpact: boolean;
  // The stats engine failed for this metric, so it's left out
  failedResult: boolean;
};

function classifyResult(e: ExperimentInterfaceStringDates): ImpactResult {
  if (e.status !== "stopped") return "other";
  if (e.results === "won" && !!e.winner) return "won";
  if (e.results === "lost") return "lost";
  return "other";
}

function getStartDate(e: ExperimentInterfaceStringDates): Date | null {
  const started = e.phases.find((p) => p.dateStarted)?.dateStarted;
  return started ? new Date(started) : null;
}

export function computeExperimentImpacts({
  experiments,
  snapshots,
  metricId,
  inverse,
  debias,
}: {
  experiments: ExperimentInterfaceStringDates[];
  snapshots: ExperimentSnapshotInterface[];
  metricId: string;
  inverse: boolean;
  debias: boolean;
}): { rows: ExperimentImpactRow[]; debiased: boolean } {
  const snapshotsByExperiment = new Map(
    snapshots.map((s) => [s.experiment, s]),
  );
  const samples: { totalUnits: number; standardError: number }[] = [];
  const allImpacts: number[] = [];

  const parsed = experiments.map((e) => {
    const variations: ({
      impact: number;
      se: number;
      lift: number | null;
    } | null)[] = [];
    let missingScaledImpact = false;
    let failedResult = false;
    const s = snapshotsByExperiment.get(e.id);
    const defaultAnalysis = s ? getSnapshotAnalysis(s) : null;
    const settings = defaultAnalysis?.settings;
    const scaled =
      s && settings
        ? getSnapshotAnalysis(s, { ...settings, differenceType: "scaled" })
        : null;
    const relative =
      s && settings
        ? getSnapshotAnalysis(s, { ...settings, differenceType: "relative" })
        : null;

    if (scaled?.results.length) {
      const res = scaled.results[0];
      res.variations.forEach((v, i) => {
        if (i === 0) return;
        const result = v.metrics[metricId];
        const failed =
          !!result && (!!result.computeFailed || !!result.errorMessage);
        if (failed) failedResult = true;
        // Placeholder keeps indexes aligned with `e.winner`; a failed result isn't a zero effect
        if (!result || failed) {
          variations.push(null);
          return;
        }
        const impact = result.expected ?? 0;
        const se = result.uplift?.stddev ?? 0;
        const lift =
          relative?.results[0]?.variations[i]?.metrics[metricId]?.expected ??
          null;
        variations.push({ impact, se, lift });
        allImpacts.push(impact);
        samples.push({
          totalUnits: v.users + res.variations[0].users,
          standardError: se,
        });
      });
    } else if (defaultAnalysis?.status === "success") {
      missingScaledImpact = true;
    }
    return { e, variations, missingScaledImpact, failedResult };
  });

  const usable = parsed.filter((p) => p.variations.some((v) => v)).length;
  const applyDebias = debias && usable >= MIN_EXPERIMENTS_TO_DEBIAS;
  const adjustment = jamesSteinAdjustment(
    allImpacts,
    getStandardErrorFromLargestSample(samples) ?? 0,
  );
  const shrink = (impact: number) =>
    applyDebias
      ? adjustment.mean +
        (1 - adjustment.adjustment) * (impact - adjustment.mean)
      : impact;

  const rows = parsed.map(
    ({ e, variations, missingScaledImpact, failedResult }) => {
      const result = classifyResult(e);
      let key: (typeof variations)[number] | undefined;
      if (result === "won") {
        key = variations[(e.winner ?? 0) - 1];
      } else if (result === "lost") {
        // The worst variation is the loss the rollback avoided
        key = variations.reduce<(typeof variations)[number] | undefined>(
          (worst, v) =>
            v &&
            (!worst ||
              (inverse ? v.impact > worst.impact : v.impact < worst.impact))
              ? v
              : worst,
          undefined,
        );
      }
      const dailyImpact = key ? shrink(key.impact) : null;
      // Positive is good, so lower-is-better metrics flip sign
      const direction = inverse ? -1 : 1;
      const value =
        dailyImpact === null || result === "other"
          ? null
          : (result === "won" ? dailyImpact : -dailyImpact) * direction;
      return {
        id: e.id,
        name: e.name,
        project: e.project ?? "",
        result,
        startDate: getStartDate(e),
        endDate: e.status === "stopped" ? getExperimentResultDate(e) : null,
        dailyImpact,
        dailyImpactSE: key?.se ?? null,
        relativeLift: key?.lift ?? null,
        annualValue: value === null ? null : value * DAYS_PER_YEAR,
        missingScaledImpact,
        failedResult,
      };
    },
  );
  return { rows, debiased: applyDebias };
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export type ImpactSummary = {
  won: number;
  wonCount: number;
  avoidedLoss: number;
  lostCount: number;
  total: number;
  // 95% interval half-width on the total
  totalCI: number;
  medianWin: number | null;
};

export function summarizeImpact(rows: ExperimentImpactRow[]): ImpactSummary {
  const wins = rows.filter((r) => r.result === "won" && r.annualValue !== null);
  const losses = rows.filter(
    (r) => r.result === "lost" && r.annualValue !== null,
  );
  const sum = (rs: ExperimentImpactRow[]) =>
    rs.reduce((acc, r) => acc + (r.annualValue ?? 0), 0);
  const variance = [...wins, ...losses].reduce(
    (acc, r) => acc + Math.pow((r.dailyImpactSE ?? 0) * DAYS_PER_YEAR, 2),
    0,
  );
  const won = sum(wins);
  const avoidedLoss = sum(losses);
  return {
    won,
    wonCount: wins.length,
    avoidedLoss,
    lostCount: losses.length,
    total: won + avoidedLoss,
    totalCI: 1.96 * Math.sqrt(variance),
    medianWin: median(wins.map((r) => r.annualValue ?? 0)),
  };
}

export function sumValueByProject(
  rows: ExperimentImpactRow[],
): Map<string, number> {
  const totals = new Map<string, number>();
  rows.forEach((r) => {
    if (r.annualValue === null) return;
    totals.set(r.project, (totals.get(r.project) ?? 0) + r.annualValue);
  });
  return totals;
}

export type MetricSeriesPoint = {
  // Start of the time this point covers, clipped to the queried range
  date: Date;
  // What the chart plots: the per-unit value, or the daily total for count metrics
  value: number;
  // The metric's daily total, in the same units as scaled impact
  total: number;
  // End of the bucket this point covers (monthly on long ranges); unset is an instant
  end?: Date;
  // False when the range ends partway through the bucket, as today does
  complete?: boolean;
};

function nextBucket(
  date: Date,
  granularity: ReturnType<typeof getDateGranularity>,
): Date {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth();
  if (granularity === "year") return new Date(Date.UTC(y + 1, 0, 1));
  if (granularity === "month") return new Date(Date.UTC(y, m + 1, 1));
  const step = { week: 7 * DAY_MS, day: DAY_MS, hour: DAY_MS / 24 }[
    granularity
  ];
  return new Date(date.getTime() + step);
}

export function toSeries(
  exploration: ProductAnalyticsExploration,
  config: ExplorationConfig,
): MetricSeriesPoint[] {
  const valueConfig =
    config.dataset.type === "metric" ? config.dataset.values[0] : undefined;
  const perUnit = (valueConfig?.showAs ?? config.showAs) === "per_unit";
  const start = new Date(exploration.dateStart);
  const end = new Date(exploration.dateEnd);
  // Ranges over ~3 months come back monthly even when daily is requested
  const granularity = getDateGranularity("day", {
    startDate: start,
    endDate: end,
  });
  return exploration.result.rows
    .flatMap((row) => {
      const day = String(row.dimensions[0] ?? "").slice(0, 10);
      const cell = row.values?.[0];
      const bucketStart = new Date(`${day}T00:00:00Z`);
      if (!cell || isNaN(bucketStart.getTime())) return [];
      const date = new Date(Math.max(bucketStart.getTime(), start.getTime()));
      const naturalEnd = nextBucket(bucketStart, granularity).getTime();
      const bucketEnd = new Date(Math.min(naturalEnd, end.getTime()));
      // Totals become daily rates so partial buckets compare with full ones
      const days = Math.max(
        (bucketEnd.getTime() - date.getTime()) / DAY_MS,
        1 / 24,
      );
      const value = getEffectiveMetricValue(
        cell,
        {
          showAs: perUnit ? "per_unit" : "total",
          isRatio: false,
          isQuantile: false,
        },
        undefined,
      );
      if (value === null) return [];
      return [
        {
          date,
          value: perUnit ? value : value / days,
          total: (cell.numerator ?? 0) / days,
          end: bucketEnd,
          // A range ending at 23:59:59.999 still completes its last day
          complete: naturalEnd - end.getTime() <= 1000,
        },
      ];
    })
    .sort((a, b) => a.date.getTime() - b.date.getTime());
}

export type CounterfactualPoint = {
  date: Date;
  end?: Date;
  complete?: boolean;
  actual: number;
  without: number;
  lower: number;
  upper: number;
  // Share of `actual` from shipped experiments, and its 95% half-width
  lift: number;
  liftCI: number;
};

// Mean of rampShare over [from, to], so a bucket counts a ship partway through it
export function averageRampShare(
  from: Date,
  to: Date,
  start: Date,
  ship: Date,
): number {
  const a = from.getTime();
  const b = to.getTime();
  const s = start.getTime();
  const e = ship.getTime();
  if (b <= a) return rampShare(from, start, ship);
  // Area under the ramp from the start up to t
  const area = (t: number) => {
    if (t <= s) return 0;
    if (e <= s) return t - s;
    if (t <= e) return (t - s) ** 2 / (2 * (e - s));
    return (e - s) / 2 + (t - e);
  };
  return (area(b) - area(a)) / (b - a);
}

// Share of a shipped effect present on `date`: linear over the run, then held
export function rampShare(date: Date, start: Date, ship: Date): number {
  const t = date.getTime();
  if (t <= start.getTime()) return 0;
  if (t >= ship.getTime()) return 1;
  return (t - start.getTime()) / (ship.getTime() - start.getTime());
}

function coveredDays(p: MetricSeriesPoint): number {
  return p.end ? Math.max((p.end.getTime() - p.date.getTime()) / DAY_MS, 0) : 1;
}

// actual ÷ (1 + Σ each winner's daily scaled impact ÷ the average daily total)
export function buildCounterfactual(
  series: MetricSeriesPoint[],
  rows: ExperimentImpactRow[],
): {
  points: CounterfactualPoint[];
  meanTotal: number;
  // False when the average total is zero or negative, so no share of it can be taken
  estimable: boolean;
} | null {
  if (!series.length) return null;
  const days = series.reduce((acc, p) => acc + coveredDays(p), 0);
  const meanTotal = days
    ? series.reduce((acc, p) => acc + p.total * coveredDays(p), 0) / days
    : series.reduce((acc, p) => acc + p.total, 0) / series.length;
  const estimable = meanTotal > 0;

  const contributors = rows.flatMap((r) =>
    estimable &&
    r.result === "won" &&
    r.dailyImpact !== null &&
    r.startDate !== null &&
    r.endDate !== null
      ? [
          {
            start: r.startDate,
            ship: r.endDate,
            share: r.dailyImpact / meanTotal,
            se: (r.dailyImpactSE ?? 0) / meanTotal,
          },
        ]
      : [],
  );

  const points = series.map((p) => {
    let s = 0;
    let v = 0;
    contributors.forEach((c) => {
      const ramp = p.end
        ? averageRampShare(p.date, p.end, c.start, c.ship)
        : rampShare(p.date, c.start, c.ship);
      s += ramp * c.share;
      v += Math.pow(ramp * c.se, 2);
    });
    const ci = 1.96 * Math.sqrt(v);
    // Guard against a non-positive divisor from a large negative estimate
    const scale = (x: number) => p.value / Math.max(1 + x, 0.01);
    return {
      date: p.date,
      end: p.end,
      complete: p.complete,
      actual: p.value,
      without: scale(s),
      lower: scale(s + ci),
      upper: scale(s - ci),
      lift: s,
      liftCI: ci,
    };
  });
  return { points, meanTotal, estimable };
}
