import { registerFactory } from "back-end/src/notifications/registry";
import { refKey } from "back-end/src/notifications/entities";
import type { EntityFactory, Hydrated } from "back-end/src/notifications/types";

// The key's name is not exposed to people who cannot see keys.
const apiKeyFactory: EntityFactory<{ type: "api_key"; id: string }> = {
  type: "api_key",
  route: () => null,
  loadMany: async (ctx, refs) =>
    new Map<string, Hydrated>(
      refs.map((ref) => [
        refKey(ref),
        { name: "An API key", exists: true, canView: true },
      ]),
    ),
};

const systemFactory: EntityFactory<{ type: "system"; id: string }> = {
  type: "system",
  route: () => null,
  loadMany: async (ctx, refs) =>
    new Map<string, Hydrated>(
      refs.map((ref) => [
        refKey(ref),
        { name: "GrowthBook", exists: true, canView: true },
      ]),
    ),
};

registerFactory(apiKeyFactory);
registerFactory(systemFactory);
