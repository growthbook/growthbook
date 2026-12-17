import isEqual from "lodash/isEqual";
import { z } from "zod";
import {
  eventUserPersonId,
  experimentDecisionNotificationPayload,
  experimentEndingSoonNotificationPayload,
  experimentGuardrailFailedNotificationPayload,
  experimentInfoSignificance,
  experimentStaleNotificationPayload,
  experimentStoppedNotificationPayload,
  experimentWarningNotificationPayload,
  type NotificationEntity,
  type WatchedEntityType,
  type WatchTopic,
} from "shared/validators";
import type { EventInterface } from "shared/types/events/event";
import type { EventName } from "shared/types/events/base-types";
import { isBookkeepingExperimentUpdate } from "back-end/src/events/experimentUpdateNoise";
import { revisionEvents } from "back-end/src/notifications/define";
import { toRevisionEvent } from "back-end/src/notifications/revisionEvent";
import type {
  ItemEvent,
  RevisionEvent,
} from "back-end/src/notifications/types";

const RESOURCES = {
  feature: "feature",
  experiment: "experiment",
  config: "config",
  constant: "constant",
  savedGroup: "saved-group",
} as const satisfies Record<string, WatchedEntityType>;

export const SIGNIFICANCE_EVENT = "experiment.info.significance";

type News = Pick<ItemEvent, "topic" | "says">;

// `active` follows a person's name, `passive` the item's when no one did it.
const by = (
  topic: WatchTopic,
  icon: string,
  active: string,
  passive: string,
  detail: string | null = null,
): News => ({ topic, says: { icon, active, passive, detail } });

// About the item itself, whoever set it off.
const itIs = (
  topic: WatchTopic,
  icon: string,
  passive: string,
  detail: string | null = null,
): News => ({ topic, says: { icon, active: null, passive, detail } });

const record = z.record(z.string(), z.unknown());
const eventData = z.object({
  object: record,
  previous_attributes: record.optional(),
});

const ROLLOUT_LABELS: Record<string, string> = {
  hashAttribute: "Assignment attribute",
  fallbackAttribute: "Fallback attribute",
  hashVersion: "Hashing",
  disableStickyBucketing: "Sticky bucketing",
  bucketVersion: "Bucketing",
  minBucketVersion: "Bucketing",
  variations: "Variations",
};
const PHASE_LABELS: Record<string, string> = {
  seed: "Seed",
  coverage: "Traffic",
  trafficSplit: "Traffic split",
  namespace: "Namespace",
  targetingCondition: "Targeting",
  savedGroupTargeting: "Targeting",
  prerequisites: "Prerequisites",
};
const DETAIL_LABELS: Record<string, string> = {
  settings: "Metrics and analysis settings",
  resultSummary: "Results summary",
  statusUpdateSchedule: "Schedule",
  name: "Name",
  description: "Description",
  hypothesis: "Hypothesis",
  owner: "Owner",
  tags: "Tags",
  project: "Project",
  projects: "Projects",
  targetingProjects: "Projects",
  targetingAllProjects: "Projects",
  customFields: "Custom fields",
  customMetricSlices: "Metric slices",
  autoRefresh: "Automatic updates",
};

const labels = (keys: string[], names: Record<string, string>) =>
  [...new Set(keys.flatMap((k) => names[k] ?? []))].join(", ") || null;

const asRecord = (v: unknown) => record.safeParse(v).data ?? {};
const latestPhase = (v: unknown) =>
  asRecord(Array.isArray(v) ? v[v.length - 1] : null);
// Names and screenshots of a variation change nothing that's served.
const servedVariations = (v: unknown) =>
  (Array.isArray(v) ? v : []).map((x) => {
    const { variationId, key } = asRecord(x);
    return { variationId, key };
  });

function experimentRollout(
  now: Record<string, unknown>,
  before: Record<string, unknown>,
): string | null {
  const phase = latestPhase(now.phases);
  const was = "phases" in before ? latestPhase(before.phases) : phase;
  const phaseKeys = Object.keys(PHASE_LABELS).filter(
    (k) =>
      // A bandit reweights itself on every update.
      !(k === "trafficSplit" && now.type === "multi-armed-bandit") &&
      !isEqual(phase[k], was[k]),
  );
  const keys = Object.keys(ROLLOUT_LABELS).filter(
    (k) =>
      k in before &&
      (k !== "variations" ||
        !isEqual(servedVariations(now[k]), servedVariations(before[k]))),
  );
  return labels([...phaseKeys, ...keys], {
    ...PHASE_LABELS,
    ...ROLLOUT_LABELS,
  });
}

// A publish has its own event, so this reports only what that one doesn't
// say. A change of status does too.
function updateNews(
  type: WatchedEntityType,
  event: EventInterface,
): News | null {
  const parsed = eventData.safeParse(event.data.data);
  if (!parsed.success) return null;
  const { object: now, previous_attributes: before = {} } = parsed.data;
  if ("archived" in before && !!before.archived !== !!now.archived) {
    return now.archived
      ? by("watched.lifecycle", "archive", "archived", "was archived")
      : by("watched.lifecycle", "undo", "unarchived", "was unarchived");
  }
  const edited = (detail: string | null) =>
    detail
      ? by("watched.details", "pencil", "edited", "was edited", detail)
      : null;
  if (type === "feature") {
    return "revision" in before
      ? null
      : edited(labels(Object.keys(before), DETAIL_LABELS));
  }
  if (type !== "experiment") return null;
  if ("status" in before || isBookkeepingExperimentUpdate(event)) return null;
  // Until it runs, nothing an experiment says is served.
  const rollout =
    now.status === "running" ? experimentRollout(now, before) : null;
  return rollout
    ? by(
        "watched.rollout",
        "rocket",
        "changed the rollout of",
        "has a new rollout",
        rollout,
      )
    : edited(labels(Object.keys(before), DETAIL_LABELS));
}

const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

function warningNews(data: unknown): News | null {
  const parsed = experimentWarningNotificationPayload.safeParse(data);
  if (!parsed.success) return null;
  const w = parsed.data;
  const health = (passive: string, detail: string | null = null) =>
    itIs("watched.health", "warning", passive, detail);
  switch (w.type) {
    case "srm":
      return health("has a sample ratio mismatch");
    case "multiple-exposures":
      return health(
        "has users in more than one variation",
        `${w.usersCount.toLocaleString("en-US")} users (${(w.percent * 100).toFixed(1)}%)`,
      );
    case "no-data":
      return health("has no data");
    case "underpowered":
      return health("is underpowered");
    case "update-failed":
      return health("couldn't update its results");
    case "scheduled-status-update-failed":
      return health(
        `couldn't ${w.scheduledStatusUpdateType} on schedule`,
        w.reason,
      );
    case "start-on-publish-skipped":
      return health("didn't start with its Feature Flag", w.reason);
    // Each failure behind one has a warning of its own.
    case "auto-update":
      return null;
  }
}

const decision = (passive: string) => (data: unknown) =>
  itIs(
    "watched.results",
    "chart",
    passive,
    experimentDecisionNotificationPayload.safeParse(data).data
      ?.decisionDescription ?? null,
  );

const EXPERIMENT_NEWS = {
  "experiment.status.started": () =>
    by("watched.lifecycle", "play", "started", "started"),
  "experiment.status.stopped": (data) => {
    const s = experimentStoppedNotificationPayload.safeParse(data).data;
    return by(
      "watched.lifecycle",
      "stop",
      "stopped",
      "stopped",
      s?.winningVariationName
        ? `Winner: ${s.winningVariationName}`
        : (s?.reason ?? null),
    );
  },
  "experiment.status.endingSoon": (data) => {
    const s = experimentEndingSoonNotificationPayload.safeParse(data).data;
    return (
      s &&
      itIs("watched.lifecycle", "clock", `ends in ${days(s.daysRemaining)}`)
    );
  },
  "experiment.status.stale": (data) => {
    const s = experimentStaleNotificationPayload.safeParse(data).data;
    return (
      s &&
      itIs(
        "watched.lifecycle",
        "clock",
        `has been running for ${days(s.daysRunning)}`,
      )
    );
  },
  [SIGNIFICANCE_EVENT]: (data) => {
    const s = experimentInfoSignificance.safeParse(data).data;
    return (
      s &&
      itIs(
        "watched.results",
        "chart",
        "has significant results",
        `${s.metricName}: ${s.variationName} is ${s.winning ? "beating" : "losing to"} the baseline`,
      )
    );
  },
  "experiment.decision.ship": decision("is ready to ship"),
  "experiment.decision.rollback": decision("should be rolled back"),
  "experiment.decision.review": decision("is ready for a decision"),
  "experiment.guardrailFailed": (data) => {
    const s = experimentGuardrailFailedNotificationPayload.safeParse(data).data;
    const failed = (s?.failedMetrics ?? []).map(
      (m) => `${m.name} (${m.variationName})`,
    );
    return itIs(
      "watched.health",
      "warning",
      "has a failing guardrail",
      [...new Set(failed)].join(", ") || null,
    );
  },
  "experiment.warning": warningNews,
} satisfies Partial<
  Record<EventName, (data: unknown) => News | null | undefined>
>;

export const ITEM_EVENTS: EventName[] = [
  ...(Object.keys(RESOURCES) as (keyof typeof RESOURCES)[]).flatMap(
    (r) => [`${r}.updated`, `${r}.deleted`] as const,
  ),
  ...(Object.keys(EXPERIMENT_NEWS) as (keyof typeof EXPERIMENT_NEWS)[]),
  ...revisionEvents(["published"]),
];

function experimentNews(event: EventInterface): News | null {
  const { data, event: name } = event.data;
  if (!(name in EXPERIMENT_NEWS)) return null;
  const read = EXPERIMENT_NEWS[name as keyof typeof EXPERIMENT_NEWS];
  return read(eventData.safeParse(data).data?.object) ?? null;
}

// Watchers are told about the item, whichever draft changed it, so newer news
// takes the place of what they haven't read.
export function publishedItem(e: RevisionEvent): ItemEvent | null {
  if (e.verb !== "published") return null;
  const { type, id } = e.entity;
  return {
    id: e.id,
    date: e.date,
    name: e.name,
    actor: e.actor,
    actorId: e.actorId,
    entity: { type, id } as NotificationEntity,
    version: "version" in e.entity ? (e.entity.version ?? null) : null,
    drafters: [e.authorId, ...e.contributorIds].filter((u) => u !== null),
    projects: [],
    deletedName: null,
    ...by(
      "watched.rollout",
      "rocket",
      "published changes to",
      "has newly published changes",
    ),
  };
}

const subject = z.object({
  id: z.string().optional(),
  experimentId: z.string().optional(),
  name: z.string().optional(),
});

function subjectOf(event: EventInterface) {
  const [resource] = event.data.event.split(".");
  if (!(resource in RESOURCES)) return null;
  const object = subject.safeParse(
    eventData.safeParse(event.data.data).data?.object,
  ).data;
  const id = object?.experimentId ?? object?.id;
  return id
    ? {
        type: RESOURCES[resource as keyof typeof RESOURCES],
        id,
        name: object?.name ?? id,
      }
    : null;
}

// The item a deletion removed.
export function deletedItem(event: EventInterface) {
  return event.data.event.endsWith(".deleted") ? subjectOf(event) : null;
}

export function toItemEvent(event: EventInterface): ItemEvent | null {
  if (!event.version) return null;
  const projects = event.data.projects ?? [];
  const revision = toRevisionEvent(event);
  if (revision) {
    const item = publishedItem(revision);
    return item && { ...item, projects };
  }
  const name = event.data.event;
  const item = subjectOf(event);
  if (!item) return null;
  const { type, id } = item;
  const deleted = deletedItem(event);
  const news = deleted
    ? by("watched.lifecycle", "trash", "deleted", "was deleted")
    : name.endsWith(".updated")
      ? updateNews(type, event)
      : experimentNews(event);
  if (!news) return null;
  return {
    id: event.id,
    date: new Date(event.dateCreated),
    name,
    actor: event.data.user,
    actorId: eventUserPersonId(event.data.user),
    entity: { type, id },
    version: null,
    drafters: [],
    projects,
    deletedName: deleted?.name ?? null,
    ...news,
  };
}
