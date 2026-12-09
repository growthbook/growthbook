import Agenda, { Job } from "agenda";
import mongoose from "mongoose";
import { groupBy } from "lodash";
import {
  dangerousCountExpiredProductAnalyticsQueriesForOrgs,
  dangerousDeleteQueriesByIds,
  dangerousFindExpiredProductAnalyticsQueriesForOrgs,
  dangerousGetOldestProductAnalyticsQueryDateForOrgs,
} from "back-end/src/models/QueryModel";
import { getOrganizationIdsWithProductAnalyticsRetention } from "back-end/src/models/OrganizationModel";
import { AnalyticsExplorationModel } from "back-end/src/models/AnalyticsExplorationModel";
import { SqlResultChunkModel } from "back-end/src/models/SqlResultChunkModel";
import { SavedQueryDataModel } from "back-end/src/models/SavedQueryDataModel";
import { dangerousScrubStoredSavedQueryAuditResults } from "back-end/src/models/AuditModel";
import {
  getBackendFeatureValue,
  trackSystemEvent,
} from "back-end/src/services/growthbook";
import { IS_CLOUD } from "back-end/src/util/secrets";
import { getProductAnalyticsRetentionCutoff } from "back-end/src/util/productAnalyticsRetention";
import { logger } from "back-end/src/util/logger";
import { metrics } from "back-end/src/util/metrics";

const JOB_NAME = "expireProductAnalyticsResults";
const METRIC_PREFIX = "product_analytics_retention";
const DAY_MS = 24 * 3600 * 1000;

export const BATCH_SIZE = 1000;
// Spreads a large backlog over several daily runs. Overridable remotely with
// the product-analytics-result-retention-max-batches flag.
export const MAX_BATCHES_PER_RUN = 200;
export const BATCH_PAUSE_MS = 200;

// A kill switch, so an unreachable flag (air-gapped installs, CDN outage) must
// keep deleting: the fallback is on.
function isEnabled(): boolean {
  return getBackendFeatureValue("product-analytics-result-retention", true);
}

function getMaxBatches(): number {
  const value = getBackendFeatureValue(
    "product-analytics-result-retention-max-batches",
    MAX_BATCHES_PER_RUN,
  );
  return Number.isInteger(value) && value >= 0 ? value : MAX_BATCHES_PER_RUN;
}

// Kept on the Agenda job between runs. Audit entries written since this change
// never hold rows, so each org's stored entries need one pass, run after it
// opts in. Orgs that opt in during a pass wait for the next one.
export type RetentionJobData = {
  auditSweptOrgs?: string[];
  auditSweep?: { orgs: string[]; cursor: string | null } | null;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type BatchStep = {
  name: string;
  // The count reported as `deleted` (the saved query steps clear, not delete)
  deletedKey: string;
  // Rows past the cutoff still stored, measured before and after the step
  countExpired?: () => Promise<number>;
  // Date of the oldest row still stored, for the backlog-age gauge
  getOldest?: () => Promise<Date | null>;
  // Processes one batch; returns how many items it saw and any totals to add
  runBatch: () => Promise<{ seen: number; counts: Record<string, number> }>;
};

export type StepResult = {
  name: string;
  // Orgs that opted in to retention this run
  orgs: number;
  batches: number;
  counts: Record<string, number>;
  deleted: number;
  // "drained": nothing older than the cutoff is left for this step
  outcome: "drained" | "capped" | "disabled" | "error";
  durationMs: number;
  expiredBefore: number | null;
  expiredAfter: number | null;
  oldestAgeDays: number | null;
};

// Measurements are best effort: a failed count must not stop the deletes
async function measure<T>(
  step: BatchStep,
  what: string,
  fn: (() => Promise<T>) | undefined,
): Promise<T | null> {
  if (!fn) return null;
  try {
    return await fn();
  } catch (e) {
    logger.warn(
      { err: e, step: step.name, what },
      "Could not measure product analytics retention backlog",
    );
    return null;
  }
}

async function runStep(
  step: BatchStep,
  maxBatches: number,
  orgs: number,
): Promise<StepResult> {
  const start = Date.now();
  const expiredBefore = await measure(step, "expiredBefore", step.countExpired);
  const counts: Record<string, number> = {};
  let batches = 0;
  let outcome: StepResult["outcome"] = "capped";
  try {
    while (batches < maxBatches) {
      // Re-checked every batch so switching the flag off stops a run early
      if (!isEnabled()) {
        outcome = "disabled";
        break;
      }
      if (batches > 0) await sleep(BATCH_PAUSE_MS);
      const res = await step.runBatch();
      batches++;
      for (const [key, n] of Object.entries(res.counts)) {
        counts[key] = (counts[key] ?? 0) + n;
      }
      if (res.seen < BATCH_SIZE) {
        outcome = "drained";
        break;
      }
    }
  } catch (e) {
    outcome = "error";
    logger.error(
      { err: e, step: step.name },
      "Product analytics result retention step failed",
    );
  }
  const durationMs = Date.now() - start;
  const expiredAfter = await measure(step, "expiredAfter", step.countExpired);
  const oldest = await measure(step, "oldest", step.getOldest);
  const result: StepResult = {
    name: step.name,
    orgs,
    batches,
    counts,
    deleted: counts[step.deletedKey] ?? 0,
    outcome,
    durationMs,
    expiredBefore,
    expiredAfter,
    oldestAgeDays: oldest ? (Date.now() - oldest.getTime()) / DAY_MS : null,
  };
  logger.info(
    { ...result, job: JOB_NAME },
    "Product analytics result retention step finished",
  );
  recordMetrics(result);
  return result;
}

function recordMetrics(result: StepResult) {
  const step = result.name;
  const tags = { step, outcome: result.outcome };
  metrics.getCounter(`${METRIC_PREFIX}.step_runs`).increment(tags);
  metrics
    .getHistogram(`${METRIC_PREFIX}.step_duration_ms`)
    .record(result.durationMs, tags);
  for (const [kind, n] of Object.entries(result.counts)) {
    metrics.getGauge(`${METRIC_PREFIX}.processed`).record(n, { step, kind });
  }
  for (const [phase, n] of [
    ["before", result.expiredBefore],
    ["after", result.expiredAfter],
  ] as const) {
    if (n === null) continue;
    metrics.getGauge(`${METRIC_PREFIX}.expired`).record(n, { step, phase });
  }
  if (result.oldestAgeDays !== null) {
    metrics
      .getGauge(`${METRIC_PREFIX}.oldest_age_days`)
      .record(result.oldestAgeDays, { step });
  }

  // Cloud only: self-hosted installs would otherwise report their retention
  // stats to us through telemetry
  if (IS_CLOUD) {
    trackSystemEvent("Product Analytics Retention Step", {
      step,
      outcome: result.outcome,
      orgs: result.orgs,
      batches: result.batches,
      durationMs: result.durationMs,
      deleted: result.deleted,
      chunksDeleted: result.counts.chunks,
      expiredBefore: result.expiredBefore ?? undefined,
      expiredAfter: result.expiredAfter ?? undefined,
      oldestAgeDays: result.oldestAgeDays ?? undefined,
    });
  }
}

function getSteps(
  // Only these orgs opted in; nothing else is touched
  orgs: string[],
  cutoff: Date,
  data: RetentionJobData,
  // Saves the job data, so a crash mid-run resumes the audit sweep in place
  persist: () => Promise<void>,
): BatchStep[] {
  const steps: BatchStep[] = [
    {
      name: "explorations",
      deletedKey: "explorations",
      countExpired: () =>
        AnalyticsExplorationModel.dangerousCountExpiredForOrgs(orgs, cutoff),
      getOldest: () =>
        AnalyticsExplorationModel.dangerousGetOldestDateCreatedForOrgs(orgs),
      runBatch: async () => {
        const deleted =
          await AnalyticsExplorationModel.dangerousDeleteExpiredForOrgs(
            orgs,
            cutoff,
            BATCH_SIZE,
          );
        return { seen: deleted, counts: { explorations: deleted } };
      },
    },
    {
      name: "queries",
      deletedKey: "queries",
      countExpired: () =>
        dangerousCountExpiredProductAnalyticsQueriesForOrgs(orgs, cutoff),
      getOldest: () => dangerousGetOldestProductAnalyticsQueryDateForOrgs(orgs),
      runBatch: async () => {
        const expired =
          await dangerousFindExpiredProductAnalyticsQueriesForOrgs(
            orgs,
            cutoff,
            BATCH_SIZE,
          );
        let queries = 0;
        let chunks = 0;
        const byOrg = groupBy(expired, (q) => q.organization);
        for (const [organization, docs] of Object.entries(byOrg)) {
          const ids = docs.map((d) => d.id);
          // Chunks first, so an interrupted run finds the queries again next time
          chunks += await SqlResultChunkModel.dangerousDeleteByQueryIds(
            organization,
            ids,
          );
          queries += await dangerousDeleteQueriesByIds(organization, ids);
        }
        return { seen: expired.length, counts: { queries, chunks } };
      },
    },
    {
      name: "savedQueries",
      deletedKey: "savedQueries",
      countExpired: () =>
        SavedQueryDataModel.dangerousCountExpiredResultsForOrgs(orgs, cutoff),
      runBatch: async () => {
        const cleared =
          await SavedQueryDataModel.dangerousClearExpiredResultsForOrgs(
            orgs,
            cutoff,
            BATCH_SIZE,
          );
        return { seen: cleared, counts: { savedQueries: cleared } };
      },
    },
  ];

  const swept = new Set(data.auditSweptOrgs ?? []);
  const unswept = orgs.filter((o) => !swept.has(o));
  if (!data.auditSweep && unswept.length) {
    data.auditSweep = { orgs: unswept, cursor: null };
  }
  const sweep = data.auditSweep;
  if (sweep) {
    steps.push({
      name: "savedQueryAudits",
      deletedKey: "auditsScrubbed",
      runBatch: async () => {
        // An org that opted out mid-pass keeps its entries
        const sweepOrgs = sweep.orgs.filter((o) => orgs.includes(o));
        const res = await dangerousScrubStoredSavedQueryAuditResults(
          sweepOrgs,
          BATCH_SIZE,
          sweep.cursor ? new mongoose.Types.ObjectId(sweep.cursor) : null,
        );
        sweep.cursor = res.lastId ? res.lastId.toHexString() : null;
        if (res.scanned < BATCH_SIZE) {
          data.auditSweptOrgs = [...(data.auditSweptOrgs ?? []), ...sweepOrgs];
          data.auditSweep = null;
        }
        await persist();
        return {
          seen: res.scanned,
          counts: { auditsScanned: res.scanned, auditsScrubbed: res.scrubbed },
        };
      },
    });
  }
  return steps;
}

export async function run(job?: Job<RetentionJobData>): Promise<StepResult[]> {
  const cutoff = getProductAnalyticsRetentionCutoff();
  const maxBatches = getMaxBatches();
  const orgs = await getOrganizationIdsWithProductAnalyticsRetention();
  const data: RetentionJobData = job?.attrs.data ?? {};
  const persist = async () => {
    if (!job) return;
    job.attrs.data = data;
    await job.save();
  };
  const results: StepResult[] = [];
  for (const step of getSteps(orgs, cutoff, data, persist)) {
    results.push(await runStep(step, maxBatches, orgs.length));
  }
  return results;
}

export default async function (agenda: Agenda) {
  agenda.define(JOB_NAME, run);

  const job = agenda.create(JOB_NAME, {});
  // Insert only: re-saving on every startup would reset nextRunAt to now (an
  // extra run per deploy) and wipe the audit sweep's cursor in the job data.
  job.unique({}, { insertOnly: true });
  job.repeatEvery("1 day");
  await job.save();
}
