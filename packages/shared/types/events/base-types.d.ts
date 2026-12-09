import { z, ZodType } from "zod";
import {
  EventApprover,
  EventRelatedEntity,
  eventRequestSources,
  eventRegistry,
} from "shared/validators";
import { DiffResult } from "./diff";
import { EventUser } from "./event-types";

export type EventRequestSource = (typeof eventRequestSources)[number];

export type WebhookEntry = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly schema: ZodType<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly extra?: ZodType<any>;
  readonly isDiff?: boolean;
  readonly firstVersion?: string;
};

type Webhook = {
  readonly [key: string]: WebhookEntry;
};

type IsWebhooks<T> = T extends {
  readonly [key: string]: Webhook;
}
  ? T
  : never;

export type EventRegistry = IsWebhooks<typeof eventRegistry>;

export type EventResource = keyof EventRegistry;

export type ResourceEvents<R extends EventResource> = keyof EventRegistry[R] &
  string;

export type EventNames<R> = R extends EventResource
  ? `${R}.${ResourceEvents<R>}`
  : never;

export type EventName = EventNames<EventResource>;

/**
 * Legacy Event Notification payload
 */
type OptionalEventNames<R> = R extends EventResource
  ? EventNames<R>
  : EventName;

export type LegacyEventPayload<
  ResourceType extends EventResource | undefined,
  Name extends
    OptionalEventNames<ResourceType> = OptionalEventNames<ResourceType>,
  DataType = never,
> = {
  event: Name;
  object: ResourceType;
  data: DataType;
  user: EventUser;
  projects: string[];
  tags: string[];
  environments: string[];
  containsSecrets: boolean;
};

export type EventPayloadSchemaType<
  Resource extends EventResource,
  Event extends ResourceEvents<Resource>,
> = EventRegistry[Resource][Event] extends {
  schema: ZodType<infer T, infer U, infer V>;
}
  ? z.infer<ZodType<T, U, V>>
  : never;

export type EventPayloadExtraAttributes<
  Resource extends EventResource,
  Event extends ResourceEvents<Resource>,
> = EventRegistry[Resource][Event] extends {
  extra: ZodType<infer T, infer U, infer V>;
}
  ? z.infer<ZodType<T, U, V>>
  : unknown;

export type EventPayloadDataType<
  Resource extends EventResource,
  Event extends ResourceEvents<Resource>,
  Obj = EventPayloadSchemaType<Resource, Event>,
  PreviousAttributes = Partial<Obj>,
> = EventRegistry[Resource][Event] extends {
  isDiff: true;
}
  ? {
      object: Obj;
      previous_attributes: PreviousAttributes;
      changes?: DiffResult;
    } & EventPayloadExtraAttributes<Resource, Event>
  : { object: Obj } & EventPayloadExtraAttributes<Resource, Event>;

/**
 * Event Notification payload
 */
export type EventPayload<
  Resource extends EventResource,
  Event extends ResourceEvents<Resource>,
> = {
  event: `${Resource}.${Event}`;
  object: Resource;
  api_version: `${number}-${number}-${number}`;
  created: number;
  data: EventPayloadDataType<Resource, Event>;
  user: EventUser;
  projects: string[];
  tags: string[];
  environments: string[];
  containsSecrets: boolean;
  requestSource?: EventRequestSource;
  relatedEntities?: EventRelatedEntity[];
  approvers?: EventApprover[];
};

type EventForResourceAndEvent<Resource, Event> = Resource extends EventResource
  ? Event extends ResourceEvents<Resource>
    ? EventPayload<Resource, Event>
    : never
  : never;

type EventForResource<Resource> = Resource extends EventResource
  ? EventForResourceAndEvent<Resource, ResourceEvents<Resource>>
  : never;

export type EventEnvelope = EventForResource<EventResource>;
