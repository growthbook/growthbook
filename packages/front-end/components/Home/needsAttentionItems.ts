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

// Rank is the position in this list: most urgent first.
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
  { label: string; color: "red" | "green" | "amber" | "gray"; tooltip: string }
> = {
  unhealthy: {
    label: "Unhealthy",
    color: "red",
    tooltip:
      "A health check failed. Results may not be trustworthy until it's fixed.",
  },
  "rollback-now": {
    label: "Roll back now",
    color: "red",
    tooltip: "Results show a regression and a rollback decision is waiting.",
  },
  "ship-now": {
    label: "Ship now",
    color: "green",
    tooltip: "Results are conclusive and a ship decision is waiting on you.",
  },
  "needs-decision": {
    label: "Needs decision",
    color: "amber",
    tooltip:
      "Results are ready for review. Decide whether to ship or roll back.",
  },
  "needs-review": {
    label: "Needs review",
    color: "amber",
    tooltip: "A change is waiting for approval before it goes live.",
  },
  draft: {
    label: "Draft",
    color: "gray",
    tooltip: "Set up but not started yet.",
  },
};

export type NeedsAttentionItem = {
  // Unique per row; also the last sort tie-break.
  key: string;
  type: ItemType;
  name: string;
  href: string;
  status: NeedsAttentionStatus;
  // Short sub-line, e.g. "Review requested".
  reason: string;
  // One sentence for the hover summary.
  summary: string;
  ownerId: string;
  // "" when the item has no Project.
  projectId: string;
  // Epoch ms.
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

// A null userId (no signed-in user) owns nothing, so nothing is a draft of yours.
function experimentStatus(
  e: ExperimentInput,
  indicatorFor: () => IndicatorInput,
  userId: string | null,
): { status: NeedsAttentionStatus; indicator: IndicatorInput } | null {
  if (e.archived) return null;
  if (e.status === "draft") {
    return userId !== null && e.owner === userId
      ? { status: "draft", indicator: {} }
      : null;
  }
  if (e.status !== "running") return null;
  // Only now, since the indicator is costly to compute for every experiment.
  const indicator = indicatorFor();
  const status = runningStatus(indicator);
  return status ? { status, indicator } : null;
}

function runningStatus(indicator: IndicatorInput): NeedsAttentionStatus | null {
  if (!indicator.needsAttention) return null;
  switch (indicator.decisionCategory) {
    case "has-issue":
      return "unhealthy";
    case "ready-for-action": {
      const result = indicator.resultStatus?.status;
      // Ready for review, or the scheduled end passed: no recommendation.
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
  const { status, indicator } = found;
  const { label, tooltip } = NEEDS_ATTENTION_STATUS[status];
  return {
    key: `exp:${e.id}`,
    type: "experiment",
    name: e.name,
    href: `/experiment/${e.id}`,
    status,
    reason:
      status === "draft" ? "Not started" : (indicator.detailedStatus ?? label),
    summary: (status !== "draft" && indicator.tooltip) || tooltip,
    ownerId: e.owner,
    projectId: e.project ?? "",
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
> & {
  featureMeta?: Pick<
    FeatureMetaInfo,
    "project" | "owner" | "archived" | "dateCreated"
  >;
};

// Your own unpublished revisions, by status.
const OWN_DRAFT_REASON: Partial<
  Record<FeatureRevisionInterface["status"], string>
> = {
  draft: "Not published",
  approved: "Approved, not published",
  "changes-requested": "Changes requested",
};

export function fromRevision(
  r: RevisionInput,
  userId: string | null,
): NeedsAttentionItem | null {
  const meta = r.featureMeta;
  // No meta: the caller can't read the Feature Flag. A newer meta date: the
  // flag was deleted and re-created, so this revision belongs to the old one.
  if (!meta || meta.archived) return null;
  if (new Date(meta.dateCreated) > new Date(r.dateCreated)) return null;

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
    summary: NEEDS_ATTENTION_STATUS[status].tooltip,
    ownerId: meta.owner,
    projectId: meta.project ?? "",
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

// Days until the planned duration ends, from the start date alone. The shared
// getSafeRolloutDaysLeft needs a snapshot, which Home doesn't load.
function safeRolloutDaysLeft(sr: SafeRolloutInterface, now: number): number {
  // A ramp schedule stores a placeholder duration and ends on its own steps.
  if (!sr.startedAt || sr.rampScheduleId) return Infinity;
  const { amount, unit } = sr.maxDuration;
  const end =
    new Date(sr.startedAt).getTime() + amount * UNIT_DAYS[unit] * DAY_MS;
  return (end - now) / DAY_MS;
}

const SAFE_ROLLOUT_COPY: Partial<
  Record<NeedsAttentionStatus, { reason: string; summary: string }>
> = {
  unhealthy: {
    reason: "Safe Rollout health check failed",
    summary: NEEDS_ATTENTION_STATUS.unhealthy.tooltip,
  },
  "rollback-now": {
    reason: "A guardrail metric is failing",
    summary: "A guardrail metric is failing. Roll this Safe Rollout back.",
  },
  "needs-decision": {
    reason: "Reached its planned duration",
    summary:
      "This Safe Rollout reached its planned duration. Ship it or roll it back.",
  },
};

export function fromSafeRollout(
  sr: SafeRolloutInterface,
  meta:
    | Pick<
        FeatureMetaInfo,
        "owner" | "project" | "archived" | "version" | "dateCreated"
      >
    | undefined,
  healthSettings: ExperimentHealthSettings,
  now: number,
): NeedsAttentionItem | null {
  if (sr.status !== "running" || !meta || meta.archived) return null;
  // A newer flag with the same key: this Safe Rollout belonged to the old one.
  if (new Date(meta.dateCreated) > new Date(sr.dateCreated)) return null;
  const daysLeft = safeRolloutDaysLeft(sr, now);
  const result = getSafeRolloutResultStatus({
    safeRollout: sr,
    healthSettings,
    daysLeft,
  })?.status;
  const status: NeedsAttentionStatus | null =
    result === "unhealthy" || result === "rollback-now"
      ? result
      : daysLeft <= 0
        ? "needs-decision"
        : null;
  const copy = status && SAFE_ROLLOUT_COPY[status];
  if (!status || !copy) return null;

  return {
    key: `sr:${sr.id}`,
    type: "feature-flag",
    name: sr.featureId,
    href: `/features/${sr.featureId}?v=${meta.version}`,
    status,
    reason: copy.reason,
    summary: copy.summary,
    ownerId: meta.owner,
    projectId: meta.project ?? "",
    updated: new Date(sr.dateUpdated).getTime(),
  };
}

type SafeRolloutMeta = Parameters<typeof fromSafeRollout>[1];

// Every item someone must act on now, in the selected Project ("" = All
// Projects), most urgent first.
export function buildNeedsAttention<E extends ExperimentInput>(input: {
  experiments: readonly E[];
  indicatorFor: (e: E) => IndicatorInput;
  revisions: readonly RevisionInput[];
  safeRollouts: readonly SafeRolloutInterface[];
  featureMeta: ReadonlyMap<string, NonNullable<SafeRolloutMeta>>;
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
    ...input.revisions.map((r) => fromRevision(r, userId)),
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

// The page is clamped here rather than stored, so a shrinking list never
// leaves the card on a page that no longer exists.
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
