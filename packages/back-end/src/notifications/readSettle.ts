import type { NotificationInterface } from "shared/validators";
import type { Context } from "back-end/src/models/BaseModel";
import { logger } from "back-end/src/util/logger";
import { refKey } from "back-end/src/notifications/entities";
import { kindOf, typesOfKind } from "back-end/src/notifications/registry";
import type { Hydrated } from "back-end/src/notifications/types";
import { TERMINAL_STATUSES } from "back-end/src/notifications/definitions/reviews.shared";

export function rowsToLazySettle(
  rows: NotificationInterface[],
  hydrated: Map<string, Hydrated>,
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
      return (
        r.recipient.type === "team" &&
        r.type === "reviews.requested" &&
        !!entity.fulfilledTeams?.includes(r.recipient.teamId)
      );
    })
    .map((r) => r.id);
}

// A settle that was missed (REST publish, migration) is repaired on read.
// Fire and forget; the hydrated status is already the truth for this response.
export function settleLazily(
  ctx: Context,
  rows: NotificationInterface[],
  hydrated: Map<string, Hydrated>,
): Set<string> {
  const ids = rowsToLazySettle(rows, hydrated);
  if (ids.length) {
    ctx.models.notifications
      .dangerousSettleByIds(ids, typesOfKind("action"), new Date())
      .catch((e) => logger.error(e, "notifications: lazy settle failed"));
  }
  return new Set(ids);
}
