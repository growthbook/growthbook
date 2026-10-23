import type {
  NotificationEntity,
  NotificationInterface,
  ReviewerRef,
} from "shared/validators";
import type { EntityRef } from "back-end/src/notifications/types";

// The revision an entity names, whichever variant field carries it.
export function entityRevision(ref: EntityRef): number | string | null {
  if ("version" in ref && ref.version !== undefined) return ref.version;
  if ("revisionId" in ref && ref.revisionId !== undefined)
    return ref.revisionId;
  return null;
}

// "feature:checkout-redesign@4", "saved-group:grp_x@rev_y", "user:u_1".
export function refKey(ref: EntityRef): string {
  const revision = entityRevision(ref);
  return revision === null
    ? `${ref.type}:${ref.id}`
    : `${ref.type}:${ref.id}@${revision}`;
}

// Matches stored rows about exactly this entity. A null variant field also
// matches rows that never had one.
export function entityFilter(
  entity: NotificationEntity,
): Record<string, unknown> {
  return entity.type === "feature"
    ? {
        "entity.type": entity.type,
        "entity.id": entity.id,
        "entity.version": entity.version ?? null,
      }
    : {
        "entity.type": entity.type,
        "entity.id": entity.id,
        "entity.revisionId": entity.revisionId ?? null,
      };
}

// Rows with the same fold key and recipient fold into one open row.
export type FoldFields = Pick<
  NotificationInterface,
  "type" | "entity" | "commentId"
>;

export function foldKey(row: FoldFields): string {
  return `${row.type}|${refKey(row.entity)}|${row.commentId ?? ""}`;
}

// A query for rows with any of these fold keys.
export function foldFilter(rows: FoldFields[]): Record<string, unknown> {
  const seen = new Map<string, FoldFields>();
  rows.forEach((r) => seen.set(foldKey(r), r));
  return {
    $or: [...seen.values()].map((r) => ({
      type: r.type,
      ...entityFilter(r.entity),
      commentId: r.commentId,
    })),
  };
}

// A member or team as the user and team factories hydrate it.
export function reviewerEntity(r: ReviewerRef): EntityRef {
  return r.type === "user"
    ? { type: "user", id: r.userId }
    : { type: "team", id: r.teamId };
}
