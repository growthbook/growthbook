import { registerFactory } from "back-end/src/notifications/registry";
import { refKey } from "back-end/src/notifications/entities";
import type { EntityFactory, Hydrated } from "back-end/src/notifications/types";

export const userFactory: EntityFactory<{ type: "user"; id: string }> = {
  type: "user",
  route: () => null,
  loadMany: async (ctx, refs) => {
    const memberIds = new Set((ctx.org.members ?? []).map((m) => m.id));
    const ids = [...new Set(refs.map((r) => r.id))];
    const users = await ctx.getUsersByIds(
      ids.filter((id) => memberIds.has(id)),
    );
    const byId = new Map(users.map((u) => [u.id, u]));
    return new Map<string, Hydrated>(
      refs.map((ref) => {
        const user = byId.get(ref.id);
        return [
          refKey(ref),
          {
            name: user ? user.name || user.email : "A former member",
            exists: !!user,
            canView: !!user,
          },
        ];
      }),
    );
  },
};

registerFactory(userFactory);
