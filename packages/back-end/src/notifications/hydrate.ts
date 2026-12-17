import {
  eventUserIdentity,
  eventUserPersonId,
  type NotificationActor,
  type NotificationInterface,
} from "shared/validators";
import type { EventUser } from "shared/types/events/event-types";
import type { Context } from "back-end/src/models/BaseModel";
import { getEventsByIds, getEventsNear } from "back-end/src/models/EventModel";
import { APP_ORIGIN } from "back-end/src/util/secrets";
import { logger } from "back-end/src/util/logger";
import { getDefinition, getFactory } from "back-end/src/notifications/registry";
import type {
  EntityRef,
  Hydrated,
  ItemEvent,
  NotificationEvent,
  Rendered,
  RevisionEvent,
  RowContext,
} from "back-end/src/notifications/types";
import { ANALYSIS_MS } from "back-end/src/notifications/definitions/watched";
import { refKey } from "back-end/src/notifications/entities";
import { rowAnchor } from "back-end/src/notifications/anchors";
import { toRevisionEvent } from "back-end/src/notifications/revisionEvent";
import {
  ANALYSIS_EVENTS,
  toItemEvent,
} from "back-end/src/notifications/itemEvent";
import { clipDetail } from "back-end/src/notifications/mentions";
import "back-end/src/notifications/factories";
import "back-end/src/notifications/definitions";

// Slack refuses a longer block.
const BODY_MAX = 2800;

const MISSING: Hydrated = { name: "", exists: false, canView: false };
const FAILED: Hydrated = { ...MISSING, failed: true };

// Per-request memo, so a feature referenced by ten rows loads once.
const memo = new WeakMap<object, Map<string, Hydrated>>();

// The event whose words a row shows: the newest edit of its event's comment,
// else that event.
export function shownEventId(
  row: Pick<NotificationInterface, "eventId" | "editEventId">,
): string {
  return row.editEventId ?? row.eventId;
}

export function asRevisionEvent(
  event: NotificationEvent | null,
): RevisionEvent | null {
  return event && "verb" in event ? event : null;
}

// One analysis sends an event for each thing it finds, and a row shows only the
// last of them, so it speaks for all of them.
async function withWholeAnalysis(
  ctx: Context,
  events: Map<string, NotificationEvent>,
): Promise<void> {
  const shown = [...events.values()].filter(
    (e): e is ItemEvent => "topic" in e && ANALYSIS_EVENTS.includes(e.name),
  );
  const near = (
    await getEventsNear(
      ctx.org.id,
      ANALYSIS_EVENTS,
      shown.map((e) => ({ objectId: e.entity.id, date: e.date })),
      ANALYSIS_MS,
    )
  ).flatMap((e) => toItemEvent(e) ?? []);
  for (const e of shown) {
    const found = new Map<string, Set<string>>([[e.says.passive, new Set()]]);
    for (const n of near) {
      if (
        n.topic !== e.topic ||
        n.entity.id !== e.entity.id ||
        Math.abs(n.date.getTime() - e.date.getTime()) > ANALYSIS_MS
      ) {
        continue;
      }
      const details = found.get(n.says.passive) ?? new Set();
      if (n.says.detail) details.add(n.says.detail);
      found.set(n.says.passive, details);
    }
    const lines = [...found].flatMap(([passive, details]) =>
      passive === e.says.passive
        ? [...details]
        : [
            [`Also ${passive}`, [...details].join(", ")]
              .filter(Boolean)
              .join(": "),
          ],
    );
    if (!lines.length) continue;
    const says = {
      ...e.says,
      detail: clipDetail(lines.join(" · ")),
      ...(lines.length > 1
        ? { body: clipDetail(lines.join("\n"), BODY_MAX) }
        : {}),
    };
    events.set(e.id, { ...e, says });
  }
}

// Keyed by shownEventId. A row whose event is gone (or no longer validates) is
// simply absent; a failed query throws, so it never reads as gone.
export async function loadRowEvents(
  ctx: Context,
  rows: Pick<NotificationInterface, "eventId" | "editEventId">[],
): Promise<Map<string, NotificationEvent>> {
  const out = new Map<string, NotificationEvent>();
  const events = await getEventsByIds(ctx.org.id, rows.map(shownEventId));
  for (const e of events) {
    const parsed = toRevisionEvent(e) ?? toItemEvent(e);
    if (parsed) out.set(e.id, parsed);
  }
  await withWholeAnalysis(ctx, out);
  return out;
}

export function eventActor(user: EventUser): NotificationActor | null {
  if (!user) return null;
  if (user.type === "system") return { type: "system", id: user.id ?? "" };
  const person = eventUserPersonId(user);
  if (person) return { type: "user", id: person };
  const identity = eventUserIdentity(user);
  return identity ? { type: "api_key", id: identity } : null;
}

export function actorRef(actor: NotificationActor | null): EntityRef | null {
  if (!actor) return null;
  return { type: actor.type, id: actor.id };
}

// Keyed by refKey. One factory call per entity type.
export async function hydrateRefs(
  ctx: Context,
  refs: EntityRef[],
): Promise<Map<string, Hydrated>> {
  const cache = memo.get(ctx) ?? new Map<string, Hydrated>();
  memo.set(ctx, cache);

  const byType = new Map<string, Map<string, EntityRef>>();
  for (const ref of refs) {
    const key = refKey(ref);
    if (cache.has(key)) continue;
    byType.set(
      ref.type,
      (byType.get(ref.type) ?? new Map<string, EntityRef>()).set(key, ref),
    );
  }

  await Promise.all(
    [...byType.entries()].map(async ([type, pending]) => {
      const factory = getFactory(type);
      if (!factory) {
        for (const key of pending.keys()) cache.set(key, MISSING);
        return;
      }
      try {
        const loaded = await factory.loadMany(ctx, [...pending.values()]);
        for (const key of pending.keys()) {
          cache.set(key, loaded.get(key) ?? MISSING);
        }
      } catch (e) {
        logger.error({ err: e, type }, "notifications: hydration failed");
        for (const key of pending.keys()) cache.set(key, FAILED);
      }
    }),
  );

  return new Map(
    refs.map((ref) => [refKey(ref), cache.get(refKey(ref)) ?? MISSING]),
  );
}

// hydrateRefs for rows, with the name of an item its own event deleted.
export async function hydrateRows(
  ctx: Context,
  rows: { row: NotificationInterface; event: NotificationEvent | null }[],
): Promise<Map<string, Hydrated>> {
  const hydrated = await hydrateRefs(
    ctx,
    rows.flatMap(({ row, event }) => rowRefs(row, event)),
  );
  for (const { row, event } of rows) {
    if (!event || !("deletedName" in event) || !event.deletedName) continue;
    const key = refKey(row.entity);
    const entity = hydrated.get(key);
    if (
      entity &&
      !entity.exists &&
      !entity.failed &&
      ctx.permissions.canReadMultiProjectResource(event.projects)
    ) {
      hydrated.set(key, { ...entity, deletedName: event.deletedName });
    }
  }
  return hydrated;
}

export function rowRefs(
  row: NotificationInterface,
  event: NotificationEvent | null,
): EntityRef[] {
  const actor = actorRef(event ? eventActor(event.actor) : null);
  return [
    row.entity,
    ...(actor ? [actor] : []),
    ...(row.recipient.type === "team"
      ? [{ type: "team" as const, id: row.recipient.teamId }]
      : []),
  ];
}

export function absoluteUrl(path: string | null): string | null {
  if (path === null) return null;
  return `${APP_ORIGIN}${path.startsWith("/") ? "" : "/"}${path}`;
}

export function rowContext(
  ref: NotificationInterface["entity"],
  entity: Hydrated,
  // The version a watched item just had published.
  published: number | null = null,
): RowContext | null {
  if (!entity.exists || !entity.canView) return null;
  const version =
    published ??
    (ref.type === "feature" ? ref.version : entity.version) ??
    null;
  return {
    name: entity.name,
    title: entity.title ?? null,
    version: version === null ? null : `v${version}`,
  };
}

// The row names the item alone, so its event says which version.
function publishedVersion(
  { entity }: NotificationInterface,
  event: NotificationEvent | null,
): number | null {
  if (!event || entity.type !== "feature") return null;
  if ("topic" in event) return event.version;
  return event.entity.type === "feature"
    ? (entity.version ?? event.entity.version ?? null)
    : null;
}

export type RenderedRow = {
  rendered: Rendered;
  path: string | null;
  entity: Hydrated;
  context: RowContext | null;
  // As a client shows it: a name, never more than the factory exposed.
  actor: (NotificationActor & { name: string }) | null;
};

// "Then" from the row's event, "now" from the hydrated entity.
export function renderRow(
  row: NotificationInterface,
  event: NotificationEvent | null,
  hydrated: Map<string, Hydrated>,
): RenderedRow {
  const entity = hydrated.get(refKey(row.entity)) ?? MISSING;
  const actorId = event ? eventActor(event.actor) : null;
  const aRef = actorRef(actorId);
  const actor = aRef ? (hydrated.get(refKey(aRef)) ?? null) : null;
  const team =
    row.recipient.type === "team"
      ? (hydrated.get(refKey({ type: "team", id: row.recipient.teamId })) ??
        null)
      : null;
  const def = getDefinition(row.type);
  const rendered: Rendered = def
    ? def.render(event, entity, { recipient: row.recipient, actor, team })
    : { title: "Notification", icon: "bell", detail: null };
  const factory = getFactory(row.entity.type);
  const path =
    entity.exists && entity.canView && factory
      ? factory.route(row.entity, rowAnchor(asRevisionEvent(event)), entity) +
        (rendered.tab ? `#${rendered.tab}` : "")
      : null;
  return {
    rendered,
    path,
    entity,
    context: rowContext(row.entity, entity, publishedVersion(row, event)),
    actor: actorId ? { ...actorId, name: actor?.name ?? "" } : null,
  };
}
