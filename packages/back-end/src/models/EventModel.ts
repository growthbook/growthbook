import { randomUUID } from "node:crypto";
import { z } from "zod";
import omit from "lodash/omit";
import mongoose, { FilterQuery } from "mongoose";
import { isEqual } from "lodash";
import {
  EventResource,
  EventRegistry,
  ResourceEvents,
  EventPayloadSchemaType,
  EventPayloadDataType,
  EventPayloadExtraAttributes,
  EventPayload,
} from "shared/types/events/base-types";
import {
  zodEventNamesEnum,
  zodEventResources,
  eventData,
  EventApprover,
  EventRelatedEntity,
} from "shared/validators";
import { EventInterface, BaseEventInterface } from "shared/types/events/event";
import { DiffResult } from "shared/types/events/diff";
import { errorStringFromZodResult } from "back-end/src/util/validation";
import { logger } from "back-end/src/util/logger";
import { ReqContext } from "back-end/types/request";
import { EventNotifier } from "back-end/src/events/notifiers/EventNotifier";
import { hasEventListener } from "back-end/src/events/listeners";
import { trackRevisionActivity } from "back-end/src/events/revisionActivityTracking";
import { currentRequestSource } from "back-end/src/services/growthbook";

const API_VERSION = "2024-07-31" as const;
const MODEL_VERSION = 1 as const;

const eventSchema = new mongoose.Schema({
  id: {
    type: String,
    unique: true,
    required: true,
  },
  dateCreated: Date,
  organizationId: {
    type: String,
    required: true,
  },
  object: {
    type: String,
    required: true,
    enum: zodEventResources,
  },
  objectId: {
    type: String,
    required: false,
  },
  event: {
    type: String,
    required: true,
    enum: zodEventNamesEnum,
  },
  version: {
    type: Number,
    required: false,
    enum: [MODEL_VERSION],
  },
  data: {
    type: Object,
    required: true,
    validate: {
      validator(value: unknown) {
        const result = eventData(z.any()).safeParse(value);

        if (!result.success) {
          const errorString = errorStringFromZodResult(result);
          logger.error(
            {
              error: JSON.stringify(errorString, null, 2),
              result: JSON.stringify(result, null, 2),
            },
            "Invalid Event data",
          );
        }

        return result.success;
      },
      message:
        "Data is invalid. Must be of type EventPayload<EventName, EventResource, any>",
    },
  },
});

eventSchema.index({ organizationId: 1, dateCreated: -1 });

type EventDocument<T, V> = mongoose.Document & BaseEventInterface<T, V>;

/**
 * Convert the Mongo document to an EventInterface, omitting Mongo default fields __v, _id
 * @param doc
 * @returns
 */
const toInterface = <T, V>(
  doc: EventDocument<T, V>,
): BaseEventInterface<T, V> =>
  omit(doc.toJSON<BaseEventInterface<T, V>>({ flattenMaps: true }), [
    "__v",
    "_id",
  ]) as BaseEventInterface<T, V>;

export const EventModel = mongoose.model<BaseEventInterface<unknown, unknown>>(
  "Event",
  eventSchema,
);

export const createEventWithPayload = async <
  Resource extends EventResource,
  Event extends ResourceEvents<Resource>,
>({
  payload,
  organizationId,
  objectId,
  notify = true,
  listen = true,
}: {
  payload: Omit<EventPayload<Resource, Event>, "api_version" | "created">;
  organizationId: string;
  objectId?: string;
  // False saves the event without delivering it to webhooks or Slack.
  // Registered event listeners still see it.
  notify?: boolean;
  // False when the caller knows no listener has anything to do for it.
  listen?: boolean;
}) => {
  // Set once saved, so a failed dispatch still reports the event as created
  let savedEventId: string | null = null;
  try {
    const eventId = `event-${randomUUID()}`;

    const doc = await EventModel.create({
      id: eventId,
      version: MODEL_VERSION,
      event: payload.event,
      object: payload.object,
      dateCreated: new Date(),
      organizationId,
      data: { ...payload, api_version: API_VERSION, created: Date.now() },
      ...(objectId ? { objectId } : {}),
    });

    const event = toInterface(doc) as BaseEventInterface<
      EventPayload<Resource, Event>,
      typeof MODEL_VERSION
    >;
    savedEventId = event.id;

    if (notify || (listen && hasEventListener(payload.event))) {
      await new EventNotifier(event.id, undefined, notify).perform();
    }

    // Returned so callers that record having announced something can tell a
    // swallowed failure from a delivered event.
    return event.id;
  } catch (e) {
    logger.error(e);
  }
  return savedEventId;
};

// createEvent can handle creating the diff

export type CreateEventData<
  Resource extends EventResource,
  Event extends ResourceEvents<Resource>,
  Payload = EventPayloadSchemaType<Resource, Event>,
> = EventRegistry[Resource][Event] extends {
  isDiff: true;
}
  ? {
      object: Payload;
      previous_object: Payload;
      changes?: DiffResult;
    } & EventPayloadExtraAttributes<Resource, Event>
  : { object: Payload } & EventPayloadExtraAttributes<Resource, Event>;

export const hasPreviousObject = <
  Resource extends EventResource,
  Event extends ResourceEvents<Resource>,
  Payload = EventPayloadSchemaType<Resource, Event>,
>(
  data: CreateEventData<Resource, Event, Payload>,
): data is {
  object: Payload;
  previous_object: Payload;
} & EventPayloadExtraAttributes<Resource, Event> =>
  Object.keys(data).includes("previous_object");

const diffData = <
  Resource extends EventResource,
  Event extends ResourceEvents<Resource>,
  Payload = EventPayloadSchemaType<Resource, Event>,
>(
  data: CreateEventData<Resource, Event, Payload>,
): EventPayloadDataType<Resource, Event, Payload> => {
  if (!hasPreviousObject(data))
    return data as unknown as EventPayloadDataType<Resource, Event, Payload>;

  const { object, previous_object, changes, ...remainingData } = data as {
    object: Record<string, unknown>;
    previous_object: Record<string, unknown>;
    changes?: DiffResult;
  };

  return {
    ...remainingData,
    object,
    previous_attributes: [
      ...new Set([
        ...Object.keys(object),
        ...Object.keys(previous_object as object),
      ]),
    ].reduce(
      (diff, key) => ({
        ...diff,
        ...(isEqual(object[key], previous_object[key])
          ? {}
          : { [key]: previous_object[key] }),
      }),
      {},
    ),
    changes,
  } as unknown as EventPayloadDataType<Resource, Event, Payload>;
};

export type CreateEventParams<
  Resource extends EventResource,
  Event extends ResourceEvents<Resource>,
  Payload = EventPayloadSchemaType<Resource, Event>,
> = {
  context: ReqContext;
  object: Resource;
  objectId?: string;
  event: Event;
  data: CreateEventData<Resource, Event, Payload>;
  containsSecrets: boolean;
  projects: string[];
  tags: string[];
  environments: string[];
  relatedEntities?: EventRelatedEntity[];
  approvers?: EventApprover[];
  notify?: boolean;
  listen?: boolean;
};

export const createEvent = async <
  Resource extends EventResource,
  Event extends ResourceEvents<Resource>,
>({
  context,
  object,
  objectId,
  event,
  data,
  containsSecrets,
  projects,
  tags,
  environments,
  relatedEntities,
  approvers,
  notify = true,
  listen = true,
}: CreateEventParams<Resource, Event>) => {
  await trackRevisionActivity(context, object, event, objectId ?? null, data);
  return createEventWithPayload<Resource, Event>({
    payload: {
      event: `${object}.${event}`,
      object,
      data: diffData(data),
      projects,
      tags,
      environments,
      containsSecrets,
      user: context.auditUser ?? { type: "system" },
      requestSource: currentRequestSource(),
      ...(relatedEntities?.length ? { relatedEntities } : {}),
      ...(approvers?.length ? { approvers } : {}),
    },
    organizationId: context.org.id,
    notify,
    listen,
    ...(objectId ? { objectId } : {}),
  });
};

/**
 * Get an event by ID
 * @param eventId
 */
export const getEvent = async (
  eventId: string,
): Promise<EventInterface | null> => {
  const doc = await EventModel.findOne({ id: eventId });
  return !doc ? null : (toInterface(doc) as EventInterface);
};

/**
 * Get an event by ID for an organization
 * @param eventId
 * @param organizationId
 */
export const getEventForOrganization = async (
  eventId: string,
  organizationId: string,
): Promise<EventInterface | null> => {
  const doc = await EventModel.findOne({ id: eventId, organizationId });
  return !doc ? null : (toInterface(doc) as EventInterface);
};

export const getEventsByIds = async (
  organizationId: string,
  ids: string[],
): Promise<EventInterface[]> => {
  if (!ids.length) return [];
  const docs = await EventModel.find({
    organizationId,
    id: { $in: [...new Set(ids)] },
  });
  return docs.map(toInterface) as EventInterface[];
};

// The named events stored within this long of each date. Every branch names the
// organization, so each can use the index.
export const getEventsNear = async (
  organizationId: string,
  names: string[],
  around: { objectId: string; date: Date }[],
  withinMs: number,
): Promise<EventInterface[]> => {
  if (!around.length) return [];
  const docs = await EventModel.find({
    $or: around.map(({ objectId, date }) => ({
      organizationId,
      dateCreated: {
        $gte: new Date(date.getTime() - withinMs),
        $lte: new Date(date.getTime() + withinMs),
      },
      event: { $in: names },
      objectId,
    })),
  }).sort({ dateCreated: 1 });
  return docs.map(toInterface) as EventInterface[];
};

// Oldest first.
export const getCommentEventsSince = async (
  organizationId: string,
  commentId: string,
  events: string[],
  since: Date,
): Promise<EventInterface[]> => {
  const docs = await EventModel.find({
    organizationId,
    dateCreated: { $gt: since },
    event: { $in: events },
    "data.data.object.commentId": commentId,
  }).sort({ dateCreated: 1 });
  return docs.map(toInterface) as EventInterface[];
};

/**
 * Get all events for an organization, and allow for pagination
 * @param organizationId
 * @param filters - object containing: page, perPage, eventTypes, from, to, sortOrder
 * @returns
 */
export const getEventsForOrganization = async (
  organizationId: string,
  filters: {
    page: number;
    perPage: number;
    eventTypes?: string[];
    from?: string;
    to?: string;
    sortOrder?: 1 | -1;
  },
  customFilter?: FilterQuery<BaseEventInterface<unknown, unknown>>,
): Promise<EventInterface[]> => {
  const query = applyFiltersToQuery(organizationId, filters);
  const docs = await EventModel.find({ ...query, ...customFilter })
    .sort([["dateCreated", filters.sortOrder ?? -1]])
    .skip((filters.page - 1) * filters.perPage)
    .limit(filters.perPage);

  return docs.map(toInterface) as EventInterface[];
};

/**
 * Get the total count of events for an organization
 * @param organizationId
 * @param filters - object containing: eventTypes, from, to
 * @returns
 */
export const getEventsCountForOrganization = async (
  organizationId: string,
  filters: {
    eventTypes?: string[];
    from?: string;
    to?: string;
  },
): Promise<number> => {
  const query = applyFiltersToQuery(organizationId, filters);
  return EventModel.countDocuments(query);
};

const applyFiltersToQuery = (
  organizationId: string,
  filters: { eventTypes?: string[]; from?: string; to?: string },
) => {
  const query: {
    organizationId: string;
    event?: unknown;
    dateCreated?: unknown;
  } = { organizationId };
  if (filters.eventTypes && filters.eventTypes.length > 0) {
    query["event"] = { $in: filters.eventTypes };
  }
  if (filters.from && filters.to) {
    query["dateCreated"] = {
      $gte: new Date(filters.from),
      $lt: new Date(filters.to),
    };
  } else if (filters.from) {
    query["dateCreated"] = { $gte: new Date(filters.from) };
  } else if (filters.to) {
    query["dateCreated"] = { $lt: new Date(filters.to) };
  }

  return query;
};

/**
 * Stream all events for an organization, newest first, as plain objects
 */
export const getEventsCursorForOrganization = (organizationId: string) =>
  EventModel.find({ organizationId }, { _id: 0, __v: 0 })
    .sort([["dateCreated", -1]])
    .lean<EventInterface>()
    .cursor();
