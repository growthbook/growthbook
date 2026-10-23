import { EventPayload, EventName, EventResource } from "./base-types";

import { EventEnvelope, LegacyEventEnvelope } from "./notification-events";

export interface BaseEventInterface<T, V> {
  id: string;
  version: V;
  event: EventName;
  dateCreated: Date;
  data: T;
  organizationId: string;
}

export type EventInterface =
  | BaseEventInterface<EventEnvelope, 1>
  | BaseEventInterface<LegacyEventEnvelope, undefined>;

export { EventPayload, EventName, EventResource };
