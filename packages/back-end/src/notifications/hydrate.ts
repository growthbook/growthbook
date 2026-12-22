import {
  eventUserIdentity,
  eventUserPersonId,
  type NotificationActor,
  type NotificationInterface,
} from "shared/validators";
import type { EventUser } from "shared/types/events/event-types";
import type { Context } from "back-end/src/models/BaseModel";
import { getEventsByIds } from "back-end/src/models/EventModel";
import { APP_ORIGIN } from "back-end/src/util/secrets";
import { logger } from "back-end/src/util/logger";
import { getDefinition, getFactory } from "back-end/src/notifications/registry";
import type {
  EntityRef,
  Hydrated,
  Rendered,
  RevisionEvent,
  RowContext,
} from "back-end/src/notifications/types";
import { refKey } from "back-end/src/notifications/entities";
import { rowAnchor } from "back-end/src/notifications/anchors";
import { toRevisionEvent } from "back-end/src/notifications/revisionEvent";
import "back-end/src/notifications/factories";
import "back-end/src/notifications/definitions";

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

// Keyed by shownEventId. A row whose event is gone (or no longer validates) is
// simply absent; a failed query throws, so it never reads as gone.
export async function loadRowEvents(
  ctx: Context,
  rows: Pick<NotificationInterface, "eventId" | "editEventId">[],
): Promise<Map<string, RevisionEvent>> {
  const out = new Map<string, RevisionEvent>();
  const events = await getEventsByIds(ctx.org.id, rows.map(shownEventId));
  for (const e of events) {
    const parsed = toRevisionEvent(e);
    if (parsed) out.set(e.id, parsed);
  }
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

export function rowRefs(
  row: NotificationInterface,
  event: RevisionEvent | null,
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
): RowContext | null {
  if (!entity.exists || !entity.canView) return null;
  const version =
    ref.type === "feature" ? (ref.version ?? null) : (entity.version ?? null);
  return {
    name: entity.name,
    title: entity.title ?? null,
    version: version === null ? null : `v${version}`,
  };
}

// A draft the reader can't see says nothing about how it's going.
function asReadable(entity: Hydrated): Hydrated {
  if (entity.canView) return entity;
  const { name, exists, canView, failed } = entity;
  return { name, exists, canView, failed };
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
  event: RevisionEvent | null,
  hydrated: Map<string, Hydrated>,
): RenderedRow {
  const entity = asReadable(hydrated.get(refKey(row.entity)) ?? MISSING);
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
      ? factory.route(row.entity, rowAnchor(event), entity)
      : null;
  return {
    rendered,
    path,
    entity,
    context: rowContext(row.entity, entity),
    actor: actorId ? { ...actorId, name: actor?.name ?? "" } : null,
  };
}
