import {
  liveReviewers,
  teamMembersLookup,
  verdictsFromFeatureReviews,
} from "shared/enterprise";
import type { NotificationEntity } from "shared/validators";
import {
  getFeatureProjectsByIds,
  getFeatureReadScopesByIds,
} from "back-end/src/models/FeatureModel";
import { getRevisionSummariesByPairs } from "back-end/src/models/FeatureRevisionModel";
import { fulfilledTeamIds } from "back-end/src/notifications/definitions/reviews.shared";
import { registerFactory } from "back-end/src/notifications/registry";
import { refKey } from "back-end/src/notifications/entities";
import { reviewTabPath } from "back-end/src/notifications/anchors";
import type { EntityFactory, Hydrated } from "back-end/src/notifications/types";

type FeatureEntity = Extract<NotificationEntity, { type: "feature" }>;

// A Feature Flag, or one of its revisions when the ref carries a version.
export const featureFactory: EntityFactory<FeatureEntity> = {
  type: "feature",
  route: (ref, anchor) => {
    const path = `/features/${encodeURIComponent(ref.id)}`;
    if (ref.version === undefined) return path;
    return reviewTabPath(path, ref.version, anchor);
  },
  loadMany: async (ctx, refs) => {
    const featureIds = [...new Set(refs.map((r) => r.id))];
    const pairs = refs.flatMap((r) =>
      r.version === undefined ? [] : [{ featureId: r.id, version: r.version }],
    );
    const [revisions, readable, existing] = await Promise.all([
      getRevisionSummariesByPairs(ctx.org.id, pairs),
      getFeatureReadScopesByIds(ctx, featureIds),
      getFeatureProjectsByIds(ctx, featureIds),
    ]);
    const canRead = new Map(readable.map((f) => [f.id, f]));
    const byPair = new Map(
      revisions.map((r) => [`${r.featureId}@${r.version}`, r]),
    );
    const membersOf = teamMembersLookup(ctx.org);
    return new Map<string, Hydrated>(
      refs.map((ref) => {
        const feature = canRead.get(ref.id);
        const canView = !!feature;
        if (ref.version === undefined) {
          return [
            refKey(ref),
            {
              name: feature ? feature.id : "",
              ...(feature?.archived ? { status: "archived" } : {}),
              exists: existing.has(ref.id),
              canView,
            },
          ];
        }
        const revision = byPair.get(`${ref.id}@${ref.version}`);
        const exists = !!revision && existing.has(ref.id);
        const verdicts = verdictsFromFeatureReviews(revision?.reviews);
        return [
          refKey(ref),
          {
            name: canView ? ref.id : "",
            ...(canView && revision?.title ? { title: revision.title } : {}),
            ...(revision
              ? {
                  status: revision.status,
                  endedAt: revision.endedAt,
                  fulfilledTeams: fulfilledTeamIds(
                    revision.requestedReviewers,
                    verdicts,
                    membersOf,
                  ),
                  verdicts,
                  asks: liveReviewers(revision.requestedReviewers),
                  authors: revision.authors,
                }
              : {}),
            archived: !!feature?.archived,
            exists,
            canView: exists && canView,
          },
        ];
      }),
    );
  },
};

registerFactory(featureFactory);
