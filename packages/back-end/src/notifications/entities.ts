import type { RevisionTargetType } from "shared/enterprise";
import type {
  NotificationEntity,
  NotificationInterface,
  ReviewerRef,
} from "shared/validators";
import type { EntityRef } from "back-end/src/notifications/types";

export function entityRevision(ref: EntityRef): number | string | null {
  if ("version" in ref && ref.version !== undefined) return ref.version;
  if ("revisionId" in ref && ref.revisionId !== undefined)
    return ref.revisionId;
  return null;
}

// Whoever a stored identity names: a member, or an API key acting as itself.
export const identityRef = (id: string): EntityRef => ({
  type: id.startsWith("key_") ? "api_key" : "user",
  id,
});

export function refKey(ref: EntityRef): string {
  const revision = entityRevision(ref);
  return revision === null
    ? `${ref.type}:${ref.id}`
    : `${ref.type}:${ref.id}@${revision}`;
}

// A null variant field also matches rows that never had one.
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

export function featureDraftEntity(r: {
  featureId: string;
  version: number;
}): NotificationEntity {
  return { type: "feature", id: r.featureId, version: r.version };
}

export function revisionEntity(r: {
  id: string;
  target: { type: RevisionTargetType; id: string };
}): NotificationEntity {
  return { type: r.target.type, id: r.target.id, revisionId: r.id };
}

export function reviewerEntity(r: ReviewerRef): EntityRef {
  return r.type === "user"
    ? { type: "user", id: r.userId }
    : { type: "team", id: r.teamId };
}
