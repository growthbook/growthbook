import type { NotificationEntity } from "shared/validators";
import {
  dangerouslyGetExperimentsByIdsBypassPermission,
  getExperimentsByIds,
} from "back-end/src/models/ExperimentModel";
import { registerFactory } from "back-end/src/notifications/registry";
import { refKey } from "back-end/src/notifications/entities";
import type { EntityFactory, Hydrated } from "back-end/src/notifications/types";

type ExperimentEntity = Extract<NotificationEntity, { type: "experiment" }>;

registerFactory<ExperimentEntity>({
  type: "experiment",
  // The page sends bandits on to their own.
  route: (ref) => `/experiment/${encodeURIComponent(ref.id)}`,
  loadMany: async (ctx, refs) => {
    const ids = refs.map((r) => r.id);
    const byId = new Map(
      (await getExperimentsByIds(ctx, ids)).map((e) => [e.id, e]),
    );
    const hidden = new Set(
      (
        await dangerouslyGetExperimentsByIdsBypassPermission(
          ctx.org.id,
          ids.filter((id) => !byId.has(id)),
        )
      ).map((e) => e.id),
    );
    return new Map<string, Hydrated>(
      refs.map((ref) => {
        const experiment = byId.get(ref.id);
        return [
          refKey(ref),
          {
            name: experiment?.name ?? "",
            archived: !!experiment?.archived,
            exists: !!experiment || hidden.has(ref.id),
            canView: !!experiment,
          },
        ];
      }),
    );
  },
} satisfies EntityFactory<ExperimentEntity>);
