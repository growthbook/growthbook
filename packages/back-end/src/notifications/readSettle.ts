import { teamMembersLookup } from "shared/enterprise";
import type {
  NotificationInterface,
  NotificationRecipient,
} from "shared/validators";
import type { Context } from "back-end/src/models/BaseModel";
import { logger } from "back-end/src/util/logger";
import { refKey } from "back-end/src/notifications/entities";
import {
  getDefinition,
  kindOf,
  typesOfKind,
} from "back-end/src/notifications/registry";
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

// Closed by an event after `date`. A close on read leaves the state date as
// it was, so it never counts.
export function closedAfter(
  row: Pick<
    NotificationInterface,
    "open" | "stateEventDate" | "eventDate" | "dateCreated"
  >,
  date: Date,
): boolean {
  return !row.open && rowStateDate(row).getTime() > date.getTime();
}

export function rowsToLazySettle(
  rows: NotificationInterface[],
  hydrated: Map<string, Hydrated>,
  membersOf: (teamId: string) => string[],
): string[] {
  return rows
    .filter(
      (r) => kindOf(r.type) === "action" && r.open && r.resolvedAt === null,
    )
    .filter((r) => {
      const entity = hydrated.get(refKey(r.entity));
      if (!entity || entity.failed) return false;
      if (!entity.exists) return true;
      if (entity.status !== undefined && TERMINAL_STATUSES.has(entity.status))
        return true;
      // A team's ask is answered once any member's verdict fulfills it.
      if (
        r.recipient.type === "team" &&
        r.type === "reviews.requested" &&
        !!entity.fulfilledTeams?.includes(r.recipient.teamId)
      ) {
        return true;
      }
      return settledSince(
        getDefinition(r.type),
        r.recipient,
        rowStateDate(r),
        entity,
        membersOf,
      );
    })
    .map((r) => r.id);
}

// A settle that was missed (REST publish, migration, a failed or late event)
// is repaired on read. Fire and forget; the hydrated status is already the
// truth for this response.
export function settleLazily(
  ctx: Context,
  rows: NotificationInterface[],
  hydrated: Map<string, Hydrated>,
): Set<string> {
  const ids = rowsToLazySettle(rows, hydrated, teamMembersLookup(ctx.org));
  if (ids.length) {
    ctx.models.notifications
      .dangerousSettleByIds(ids, typesOfKind("action"), new Date())
      .catch((e) => logger.error(e, "notifications: lazy settle failed"));
  }
  return new Set(ids);
}
