import type {
  ExperimentHealthSettings,
  ExperimentInterfaceStringDates,
  ExperimentResultStatusData,
} from "shared/types/experiment";
import {
  getSafeRolloutResultStatus,
  type StatusIndicatorData,
} from "shared/enterprise";
import type { SafeRolloutInterface } from "shared/types/safe-rollout";
import type { FeatureMetaInfo } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import { eventUserPersonId } from "shared/validators";
import type { ItemType } from "./itemTypes";

export const NEEDS_ATTENTION_ORDER = [
  "unhealthy",
  "rollback-now",
  "ship-now",
  "needs-decision",
  "needs-review",
  "draft",
] as const;
export type NeedsAttentionStatus = (typeof NEEDS_ATTENTION_ORDER)[number];

export const NEEDS_ATTENTION_STATUS: Record<
  NeedsAttentionStatus,
  {
    label: string;
    color: "red" | "green" | "amber" | "gray";
    description: string;
  }
> = {
  unhealthy: {
    label: "Unhealthy",
    color: "red",
    description:
      "A health check failed. Results may not be trustworthy until it's fixed.",
  },
  "rollback-now": {
    label: "Roll back now",
    color: "red",
    description:
      "Results show a regression and a rollback decision is waiting.",
  },
  "ship-now": {
    label: "Ship now",
    color: "green",
    description:
      "Results are conclusive and a ship decision is waiting on you.",
  },
  "needs-decision": {
    label: "Needs decision",
    color: "amber",
    description:
      "Results are ready for review. Decide whether to ship or roll back.",
  },
  "needs-review": {
    label: "Needs review",
    color: "amber",
    description: "A change is waiting for approval before it goes live.",
  },
  draft: {
    label: "Draft",
    color: "gray",
    description: "Set up but not started yet.",
  },
};

export type NeedsAttentionItem = {
  key: string;
  type: ItemType;
  name: string;
  href: string;
  status: NeedsAttentionStatus;
  reason: string;
  summary: string;
  ownerId: string;
  projectId: string | null;
  updated: number;
};

type ExperimentInput = Pick<
  ExperimentInterfaceStringDates,
  "id" | "name" | "status" | "archived" | "owner" | "project" | "dateUpdated"
>;
type IndicatorInput = Pick<
  StatusIndicatorData,
  "needsAttention" | "decisionCategory" | "detailedStatus" | "tooltip"
> & { resultStatus?: Pick<ExperimentResultStatusData, "status"> };

type ItemStatus = Pick<NeedsAttentionItem, "status" | "reason" | "summary">;

function experimentStatus(
  e: ExperimentInput,
  indicatorFor: () => IndicatorInput,
  userId: string | null,
): ItemStatus | null {
  if (e.archived) return null;
  if (e.status === "draft") {
    return userId !== null && e.owner === userId
      ? {
          status: "draft",
          reason: "Not started",
          summary: NEEDS_ATTENTION_STATUS.draft.description,
        }
      : null;
  }
  if (e.status !== "running") return null;
  const indicator = indicatorFor();
  const status = runningStatus(indicator);
  if (!status) return null;
  const { label, description } = NEEDS_ATTENTION_STATUS[status];
  return {
    status,
    reason: indicator.detailedStatus ?? label,
    summary: indicator.tooltip || description,
  };
}

function runningStatus(indicator: IndicatorInput): NeedsAttentionStatus | null {
  if (!indicator.needsAttention) return null;
  switch (indicator.decisionCategory) {
    case "has-issue":
      return "unhealthy";
    case "ready-for-action": {
      const result = indicator.resultStatus?.status;
      return result === "ship-now" || result === "rollback-now"
        ? result
        : "needs-decision";
    }
    case "collecting-data":
    case undefined:
      return null;
  }
}

export function fromExperiment(
  e: ExperimentInput,
  indicatorFor: () => IndicatorInput,
  userId: string | null,
): NeedsAttentionItem | null {
  const found = experimentStatus(e, indicatorFor, userId);
  if (!found) return null;
  return {
    key: `exp:${e.id}`,
    type: "experiment",
    name: e.name,
    href: `/experiment/${e.id}`,
    ...found,
    ownerId: e.owner,
    projectId: e.project || null,
    updated: new Date(e.dateUpdated).getTime(),
  };
}

type RevisionInput = Pick<
  FeatureRevisionInterface,
  | "featureId"
  | "version"
  | "status"
  | "createdBy"
  | "dateCreated"
  | "dateUpdated"
>;
type FlagMeta = Pick<
  FeatureMetaInfo,
  "owner" | "project" | "archived" | "version" | "dateCreated"
>;

function predatesCurrentFlag(
  meta: Pick<FeatureMetaInfo, "dateCreated">,
  created: Date | string,
): boolean {
  return new Date(meta.dateCreated) > new Date(created);
}

const OWN_DRAFT_REASON: Partial<
  Record<FeatureRevisionInterface["status"], string>
> = {
  draft: "Not published",
  approved: "Approved, not published",
  "changes-requested": "Changes requested",
};

export function fromRevision(
  r: RevisionInput,
  meta: Omit<FlagMeta, "version"> | undefined,
  userId: string | null,
): NeedsAttentionItem | null {
  if (!meta || meta.archived) return null;
  if (predatesCurrentFlag(meta, r.dateCreated)) return null;

  const ownReason =
    userId !== null && eventUserPersonId(r.createdBy) === userId
      ? OWN_DRAFT_REASON[r.status]
      : undefined;
  const status: NeedsAttentionStatus | null =
    r.status === "pending-review" ? "needs-review" : ownReason ? "draft" : null;
  if (!status) return null;

  return {
    key: `rev:${r.featureId}:${r.version}`,
    type: "feature-flag",
    name: r.featureId,
    href: `/features/${r.featureId}?v=${r.version}`,
    status,
    reason: ownReason ?? "Review requested",
    summary: NEEDS_ATTENTION_STATUS[status].description,
    ownerId: meta.owner,
    projectId: meta.project || null,
    updated: new Date(r.dateUpdated).getTime(),
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const UNIT_DAYS: Record<SafeRolloutInterface["maxDuration"]["unit"], number> = {
  weeks: 7,
  days: 1,
  hours: 1 / 24,
  minutes: 1 / 1440,
};

function safeRolloutDaysLeft(sr: SafeRolloutInterface, now: number): number {
  if (!sr.startedAt || sr.rampScheduleId) return Infinity;
  const { amount, unit } = sr.maxDuration;
  const end =
    new Date(sr.startedAt).getTime() + amount * UNIT_DAYS[unit] * DAY_MS;
  return (end - now) / DAY_MS;
}

type SafeRolloutOutcome =
  | "no-data"
  | "unhealthy"
  | "rollback-now"
  | "past-duration";

const SAFE_ROLLOUT_OUTCOMES: Record<SafeRolloutOutcome, ItemStatus> = {
  "no-data": {
    status: "unhealthy",
    reason: "No data collected",
    summary:
      "This Safe Rollout hasn't collected any users. Check its Data Source and Experiment Assignment Table.",
  },
  unhealthy: {
    status: "unhealthy",
    reason: "Safe Rollout health check failed",
    summary: NEEDS_ATTENTION_STATUS.unhealthy.description,
  },
  "rollback-now": {
    status: "rollback-now",
    reason: "A guardrail metric is failing",
    summary: "A guardrail metric is failing. Roll this Safe Rollout back.",
  },
  "past-duration": {
    status: "needs-decision",
    reason: "Reached its planned duration",
    summary:
      "This Safe Rollout reached its planned duration. Ship it or roll it back.",
  },
};

function safeRolloutOutcome(
  sr: SafeRolloutInterface,
  healthSettings: ExperimentHealthSettings,
  daysLeft: number,
): SafeRolloutOutcome | null {
  const result = getSafeRolloutResultStatus({
    safeRollout: sr,
    healthSettings,
    daysLeft,
  })?.status;
  if (result === "unhealthy") return result;
  // A ramp schedule's monitoring takes no snapshots in manual mode, and the ramp
  // pauses itself on a failing guardrail.
  if (sr.rampScheduleId) return null;
  if (result === "no-data" || result === "rollback-now") return result;
  return daysLeft <= 0 ? "past-duration" : null;
}

export function fromSafeRollout(
  sr: SafeRolloutInterface,
  meta: FlagMeta | undefined,
  healthSettings: ExperimentHealthSettings,
  now: number,
): NeedsAttentionItem | null {
  if (sr.status !== "running" || !meta || meta.archived) return null;
  if (predatesCurrentFlag(meta, sr.dateCreated)) return null;
  const outcome = safeRolloutOutcome(
    sr,
    healthSettings,
    safeRolloutDaysLeft(sr, now),
  );
  if (!outcome) return null;

  return {
    key: `sr:${sr.id}`,
    type: "feature-flag",
    name: sr.featureId,
    href: `/features/${sr.featureId}?v=${meta.version}`,
    ...SAFE_ROLLOUT_OUTCOMES[outcome],
    ownerId: meta.owner,
    projectId: meta.project || null,
    updated: new Date(sr.dateUpdated).getTime(),
  };
}

export function buildNeedsAttention<E extends ExperimentInput>(input: {
  experiments: readonly E[];
  indicatorFor: (e: NoInfer<E>) => IndicatorInput;
  revisions: readonly RevisionInput[];
  safeRollouts: readonly SafeRolloutInterface[];
  featureMeta: ReadonlyMap<string, FlagMeta>;
  healthSettings: ExperimentHealthSettings;
  userId: string | null;
  project: string;
  now: number;
}): NeedsAttentionItem[] {
  const { userId, project } = input;
  const items = [
    ...input.experiments.map((e) =>
      fromExperiment(e, () => input.indicatorFor(e), userId),
    ),
    ...input.revisions.map((r) =>
      fromRevision(r, input.featureMeta.get(r.featureId), userId),
    ),
    ...input.safeRollouts.map((sr) =>
      fromSafeRollout(
        sr,
        input.featureMeta.get(sr.featureId),
        input.healthSettings,
        input.now,
      ),
    ),
  ];
  const rank = (s: NeedsAttentionStatus) => NEEDS_ATTENTION_ORDER.indexOf(s);
  return items
    .filter((i): i is NeedsAttentionItem => i !== null)
    .filter((i) => !project || i.projectId === project)
    .sort(
      (a, b) =>
        rank(a.status) - rank(b.status) ||
        b.updated - a.updated ||
        a.key.localeCompare(b.key),
    );
}

export const NEEDS_ATTENTION_PAGE_SIZE = 6;

export function paginate<T>(
  items: readonly T[],
  requestedPage: number,
  perPage: number = NEEDS_ATTENTION_PAGE_SIZE,
): {
  rows: T[];
  page: number;
  pageCount: number;
  first: number;
  last: number;
  total: number;
} {
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / perPage));
  const page = Math.min(Math.max(1, requestedPage), pageCount);
  const start = (page - 1) * perPage;
  const rows = items.slice(start, start + perPage);
  return {
    rows,
    page,
    pageCount,
    first: total ? start + 1 : 0,
    last: start + rows.length,
    total,
  };
}
