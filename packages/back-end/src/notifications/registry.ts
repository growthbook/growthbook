import type { ChannelId, NotificationKind } from "shared/validators";
import type {
  Channel,
  EntityFactory,
  EntityRef,
  NotificationDefinition,
} from "back-end/src/notifications/types";

const definitions = new Map<string, NotificationDefinition>();
const factories = new Map<string, EntityFactory>();
const channels = new Map<ChannelId, Channel>();

const heard = new Set<string>();

export function registerDefinition(def: NotificationDefinition): void {
  if (definitions.has(def.type)) {
    throw new Error(`Notification definition "${def.type}" registered twice`);
  }
  definitions.set(def.type, def);
  for (const rule of [
    { events: def.on },
    ...(def.closesOn ?? []),
    ...(def.reopensOn ?? []),
    ...(def.updatesOn ?? []),
    ...(def.removesOn ?? []),
  ]) {
    rule.events.forEach((e) => heard.add(e));
  }
}

export function isNotificationEvent(name: string): boolean {
  return heard.has(name);
}

export function registerFactory<R extends EntityRef>(
  factory: EntityFactory<R>,
): void {
  if (factories.has(factory.type)) {
    throw new Error(`Entity factory "${factory.type}" registered twice`);
  }
  factories.set(factory.type, factory as EntityFactory);
}

export function registerChannel(channel: Channel): void {
  if (channels.has(channel.id)) {
    throw new Error(`Notification channel "${channel.id}" registered twice`);
  }
  channels.set(channel.id, channel);
}

export function getDefinition(type: string): NotificationDefinition | null {
  return definitions.get(type) ?? null;
}

export function getFactory(type: string): EntityFactory | null {
  return factories.get(type) ?? null;
}

export function getChannel(id: ChannelId): Channel | null {
  return channels.get(id) ?? null;
}

export function getChannels(): Channel[] {
  return [...channels.values()];
}

export function getDefinitions(): NotificationDefinition[] {
  return [...definitions.values()];
}

// A type with no definition reads as info: nothing waits on it.
export function kindOf(type: string): NotificationKind {
  return definitions.get(type)?.kind ?? "info";
}

export function typesOfKind(kind: NotificationKind): string[] {
  return getDefinitions()
    .filter((d) => d.kind === kind)
    .map((d) => d.type);
}

// Reading a row of these types settles it for its recipient.
export function typesClosedByRead(): string[] {
  return getDefinitions()
    .filter((d) => d.kind === "info" || d.closesOnRead)
    .map((d) => d.type);
}
