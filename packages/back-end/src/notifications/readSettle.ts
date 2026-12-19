import { teamMembersLookup } from "shared/enterprise";
import type {
  NotificationInterface,
  NotificationRecipient,
} from "shared/validators";
import type { Context } from "back-end/src/models/BaseModel";
import { logger } from "back-end/src/util/logger";
import { refKey } from "back-end/src/notifications/entities";
import { getDefinition, kindOf } from "back-end/src/notifications/registry";
import type {
  Hydrated,
  NotificationDefinition,
} from "back-end/src/notifications/types";
import { TERMINAL_STATUSES } from "back-end/src/notifications/definitions/reviews.shared";

// Whether an event after `since` settled the ask, by the entity as it stands.
// Handled first (a retry, or jobs out of order), that event found no row to
// close. A lookup that failed settles nothing.
export function settledSince(
  def: Pick<NotificationDefinition, "stillOpen"> | null,
  recipient: NotificationRecipient,
  since: Date,
  live: Hydrated,
  membersOf: (teamId: string) => string[],
): boolean {
  if (!def?.stillOpen || live.failed) return false;
  return !def.stillOpen({ recipient, since, live, membersOf });
}

// When the newest event that opened, closed or kept the row open happened.
export function rowStateDate(
  row: Pick<
    NotificationInterface,
    "stateEventDate" | "eventDate" | "dateCreated"
  >,
): Date {
  return row.stateEventDate ?? row.eventDate ?? row.dateCreated;
}

// A close on read leaves the state date as it was, so it never counts.
export function closedAfter(
  row: Pick<
    NotificationInterface,
    "open" | "stateEventDate" | "eventDate" | "dateCreated"
  >,
  date: Date,
): boolean {
  return !row.open && rowStateDate(row).getTime() > date.getTime();
}

// News the live draft has moved past. A lookup that failed settles nothing.
export function isOldNews(
  row: Pick<NotificationInterface, "type"> & { actorId?: string | null },
  live: Hydrated | undefined,
): boolean {
  const def = getDefinition(row.type);
  if (!def?.stillNews || !live?.exists || live.failed) return false;
  return !def.stillNews({ actorId: row.actorId ?? null, live });
}

export function rowsToLazySettle(
  rows: (NotificationInterface & { actorId?: string | null })[],
  hydrated: Map<string, Hydrated>,
  membersOf: (teamId: string) => string[],
): NotificationInterface[] {
  return rows
    .filter((r) => r.open && r.resolvedAt === null)
    .filter((r) => {
      const entity = hydrated.get(refKey(r.entity));
      if (!entity || entity.failed) return false;
      const def = getDefinition(r.type);
      const ended =
        !entity.exists ||
        (entity.status !== undefined && TERMINAL_STATUSES.has(entity.status));
      const sinceEnd = !!entity.endedAt && rowStateDate(r) > entity.endedAt;
      if (ended && !sinceEnd) return !def?.reportsEnd;
      if (isOldNews(r, entity)) return true;
      if (kindOf(r.type) !== "action") return false;
      // A team's ask is answered once any member's verdict fulfills it.
      if (
        r.recipient.type === "team" &&
        r.type === "reviews.requested" &&
        !!entity.fulfilledTeams?.includes(r.recipient.teamId)
      ) {
        return true;
      }
      return settledSince(def, r.recipient, rowStateDate(r), entity, membersOf);
    });
}

// A settle that was missed (REST publish, migration, a failed or late event)
// is repaired on read. Fire and forget; the hydrated status is already the
// truth for this response.
export function settleLazily(
  ctx: Context,
  rows: Parameters<typeof rowsToLazySettle>[0],
  hydrated: Map<string, Hydrated>,
): Set<string> {
  const settled = rowsToLazySettle(rows, hydrated, teamMembersLookup(ctx.org));
  if (settled.length) {
    ctx.models.notifications
      .dangerousSettle(settled, new Date())
      .catch((e) => logger.error(e, "notifications: lazy settle failed"));
  }
  return new Set(settled.map((r) => r.id));
}
