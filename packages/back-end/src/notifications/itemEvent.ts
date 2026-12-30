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
import { participants } from "back-end/src/notifications/definitions/reviews.shared";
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
  // Names the fields that had no value before, which a stored
  // previous_attributes leaves out.
  changes: z.object({ added: record.optional() }).optional(),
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
const FLAG_LABELS: Record<string, string> = {
  defaultValue: "Default value",
  baseConfig: "Config",
  rules: "Rules",
  enabled: "Environments",
  prerequisites: "Prerequisites",
  holdout: "Holdout",
  project: "Projects",
  targetingProjects: "Projects",
  targetingAllProjects: "Projects",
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

// The variation a stopped experiment still serves.
const releasedVariation = (v: unknown) => {
  const { releasedVariationId, excludeFromPayload } = asRecord(v);
  return (!excludeFromPayload && releasedVariationId) || null;
};

function experimentRollout(
  now: Record<string, unknown>,
  before: Record<string, unknown>,
): string | null {
  if (now.status === "stopped") {
    return "resultSummary" in before &&
      releasedVariation(now.resultSummary) !==
        releasedVariation(before.resultSummary)
      ? "Temporary rollout"
      : null;
  }
  // Until it runs, nothing an experiment says is served.
  if (now.status !== "running") return null;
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

function flagRollout(
  now: Record<string, unknown>,
  before: Record<string, unknown>,
): string | null {
  const each = (environments: unknown, field: string) =>
    Object.entries(asRecord(environments)).map(([env, settings]) => [
      env,
      asRecord(settings)[field],
    ]);
  const inEnvironments = ["rules", "enabled"].filter(
    (field) =>
      "environments" in before &&
      !isEqual(each(now.environments, field), each(before.environments, field)),
  );
  return labels([...inEnvironments, ...Object.keys(before)], FLAG_LABELS);
}

const versionOf = (feature: Record<string, unknown>) => {
  const { version } = asRecord(feature.revision);
  return typeof version === "number" ? version : null;
};

const archiving = (archived: boolean) =>
  archived
    ? by("watched.lifecycle", "archive", "archived", "was archived")
    : by("watched.lifecycle", "undo", "unarchived", "was unarchived");

const edited = (detail: string | null) =>
  by("watched.details", "pencil", "edited", "was edited", detail);

const published = (detail: string | null = null) =>
  by(
    "watched.rollout",
    "rocket",
    "published changes to",
    "has newly published changes",
    detail,
  );

// Saved Groups, Configs and Constants change only through a publish, which has
// its own event. So does an experiment that starts or stops.
function updateNews(
  type: WatchedEntityType,
  event: EventInterface,
): News | null {
  const parsed = eventData.safeParse(event.data.data);
  if (!parsed.success || (type !== "feature" && type !== "experiment")) {
    return null;
  }
  const { object: now, previous_attributes = {}, changes } = parsed.data;
  const before: Record<string, unknown> = {
    ...Object.fromEntries(
      Object.keys(changes?.added ?? {}).map((key) => [key, undefined]),
    ),
    ...previous_attributes,
  };
  if ("archived" in before && !!before.archived !== !!now.archived) {
    return archiving(!!now.archived);
  }
  const detail = labels(Object.keys(before), DETAIL_LABELS);
  if (type === "feature") {
    if (!("revision" in before) || versionOf(before) === versionOf(now)) {
      return detail ? edited(detail) : null;
    }
    const rollout = flagRollout(now, before);
    return rollout ? published(rollout) : edited(detail);
  }
  if ("status" in before) {
    return now.status === "draft"
      ? by(
          "watched.lifecycle",
          "undo",
          "changed the status of",
          "went back to draft",
          "Back to draft",
        )
      : null;
  }
  if (isBookkeepingExperimentUpdate(event)) return null;
  const rollout = experimentRollout(now, before);
  return rollout
    ? by(
        "watched.rollout",
        "rocket",
        "changed the rollout of",
        "has a new rollout",
        rollout,
      )
    : detail
      ? edited(detail)
      : null;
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
      if (w.willRetry) return null;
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

// What one analysis can report, each with an event of its own.
export const ANALYSIS_EVENTS = Object.keys(EXPERIMENT_NEWS).filter(
  (name) => !name.startsWith("experiment.status."),
);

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
    participants: participants(e, { includeReviewers: true }).flatMap((r) =>
      r.type === "user" ? [r.userId] : [],
    ),
    projects: [],
    deletedName: null,
    ...(e.archives === null ? published() : archiving(e.archives)),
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
  const data = eventData.safeParse(event.data.data).data?.object;
  const object = subject.safeParse(data).data;
  const id = object?.experimentId ?? object?.id;
  return id
    ? {
        type: RESOURCES[resource as keyof typeof RESOURCES],
        id,
        name: object?.name ?? id,
        version: versionOf(data ?? {}),
      }
    : null;
}

// The item a deletion removed.
export function deletedItem(event: EventInterface) {
  return event.data.event.endsWith(".deleted") ? subjectOf(event) : null;
}

// Without a project, these take read access to everything.
const ONE_PROJECT: WatchedEntityType[] = ["experiment", "config", "constant"];

const readScope = (
  type: NotificationEntity["type"],
  projects: string[] = [],
) =>
  !projects.length && ONE_PROJECT.some((t) => t === type) ? [""] : projects;

export function toItemEvent(event: EventInterface): ItemEvent | null {
  if (!event.version) return null;
  const revision = toRevisionEvent(event);
  if (revision) {
    // Ramps, kill switches and other publishes nobody reviews have no such
    // event, so a Feature Flag's news is the update every publish makes.
    if (revision.entity.type === "feature") return null;
    const item = publishedItem(revision);
    return (
      item && {
        ...item,
        projects: readScope(item.entity.type, event.data.projects),
      }
    );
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
    version: type === "feature" && !deleted ? item.version : null,
    participants: [],
    projects: readScope(type, event.data.projects),
    deletedName: deleted?.name ?? null,
    ...news,
  };
}
