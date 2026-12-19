import {
  liveReviewers,
  revisionTargetType,
  teamMembersLookup,
  verdictsFromRevisionReviews,
  type RevisionTargetType,
} from "shared/enterprise";
import type { NotificationEntity } from "shared/validators";
import { getAdapter } from "back-end/src/revisions";
import { fulfilledTeamIds } from "back-end/src/notifications/definitions/reviews.shared";
import { registerFactory } from "back-end/src/notifications/registry";
import { refKey } from "back-end/src/notifications/entities";
import { reviewTabPath } from "back-end/src/notifications/anchors";
import type { EntityFactory, Hydrated } from "back-end/src/notifications/types";

type GenericEntity = Extract<NotificationEntity, { revisionId?: string }>;

const ENTITY_ROUTES: Record<RevisionTargetType, string> = {
  "saved-group": "/saved-groups",
  constant: "/constants",
  config: "/configs",
  "sdk-connection": "/sdks",
};

function entityName(entity: Record<string, unknown>, fallback: string) {
  for (const field of ["groupName", "name", "key"]) {
    const value = entity[field];
    if (typeof value === "string" && value) return value;
  }
  return fallback;
}

// Names and read access come from the live entity through the adapter registry.
export function genericFactory(
  type: RevisionTargetType,
): EntityFactory<GenericEntity> {
  return {
    type,
    route: (ref, anchor, entity) => {
      // Constants and Configs are addressed by key.
      const path = `${ENTITY_ROUTES[type]}/${encodeURIComponent(entity?.key ?? ref.id)}`;
      return ref.revisionId === undefined
        ? path
        : reviewTabPath(path, entity?.version, anchor);
    },
    loadMany: async (ctx, refs) => {
      const ids = [...new Set(refs.map((r) => r.id))];
      const revisionIds = [
        ...new Set(
          refs.flatMap((r) =>
            r.revisionId === undefined ? [] : [r.revisionId],
          ),
        ),
      ];
      const model = getAdapter(type).getModel(ctx);
      const [entities, revisions] = await Promise.all([
        model ? model.getReadScopesByIds(ids) : Promise.resolve([]),
        ctx.models.revisions.dangerousGetByIdsForHydration(revisionIds),
      ]);
      const readable = new Map(
        entities.map((e) => [String(e.id), e as Record<string, unknown>]),
      );
      const byId = new Map(revisions.map((r) => [r.id, r]));
      const membersOf = teamMembersLookup(ctx.org);
      return new Map<string, Hydrated>(
        refs.map((ref) => {
          const entity = readable.get(ref.id);
          const name = entity ? entityName(entity, ref.id) : "";
          // Only Constants and Configs are addressed by key: an SDK
          // Connection's key is its client key, and its page takes the id.
          const key =
            (type === "constant" || type === "config") &&
            typeof entity?.key === "string" &&
            entity.key
              ? { key: entity.key }
              : {};
          if (ref.revisionId === undefined) {
            // Read-filtered, so an entity the viewer cannot read looks deleted.
            return [
              refKey(ref),
              { name, ...key, exists: !!entity, canView: !!entity },
            ];
          }
          const revision = byId.get(ref.revisionId);
          if (
            !revision ||
            revision.target.type !== type ||
            revision.target.id !== ref.id
          ) {
            return [refKey(ref), { name: "", exists: false, canView: false }];
          }
          const verdicts = verdictsFromRevisionReviews(revision.reviews);
          return [
            refKey(ref),
            {
              name,
              ...key,
              ...(entity && revision.title ? { title: revision.title } : {}),
              ...(revision.version !== undefined
                ? { version: revision.version }
                : {}),
              status: revision.status,
              ...(revision.resolution
                ? { endedAt: revision.resolution.dateCreated }
                : {}),
              fulfilledTeams: fulfilledTeamIds(
                revision.requestedReviewers,
                verdicts,
                membersOf,
              ),
              verdicts,
              asks: liveReviewers(revision.requestedReviewers),
              authors: [
                ...(revision.authorId ? [revision.authorId] : []),
                ...(revision.contributors ?? []),
              ],
              archived: entity?.archived === true,
              exists: true,
              canView: !!entity,
            },
          ];
        }),
      );
    },
  };
}

revisionTargetType.forEach((type) => registerFactory(genericFactory(type)));
