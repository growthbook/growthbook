import { registerFactory } from "back-end/src/notifications/registry";
import { refKey } from "back-end/src/notifications/entities";
import type { EntityFactory, Hydrated } from "back-end/src/notifications/types";

export const teamFactory: EntityFactory<{ type: "team"; id: string }> = {
  type: "team",
  route: () => null,
  loadMany: async (ctx, refs) => {
    // Request contexts carry the org's teams; job contexts load them once.
    const teams = ctx.teams?.length
      ? ctx.teams
      : await ctx.models.teams.getAll();
    const byId = new Map(teams.map((t) => [t.id, t]));
    return new Map<string, Hydrated>(
      refs.map((ref) => {
        const team = byId.get(ref.id);
        return [
          refKey(ref),
          { name: team?.name ?? "", exists: !!team, canView: !!team },
        ];
      }),
    );
  },
};

registerFactory(teamFactory);
