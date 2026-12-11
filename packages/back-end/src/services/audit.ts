import {
  AuditInterfaceTemplate,
  EntityType,
  EventType,
  EventTypes,
} from "shared/types/audit";
import { entityTypes } from "shared/constants";
import { findAuditByEntityList } from "back-end/src/models/AuditModel";
import { ApiReqContext } from "back-end/types/api";
import { ReqContext } from "back-end/types/request";

export function isValidAuditEntityType(type: string): type is EntityType {
  return entityTypes.includes(type as EntityType);
}

export async function getRecentWatchedAudits(
  context: ReqContext,
  userId: string,
) {
  const organization = context.org.id;
  const userWatches = await context.models.watch.getWatchedByUser(userId);

  if (!userWatches) {
    return [];
  }
  const startTime = new Date();
  startTime.setDate(startTime.getDate() - 7);

  const experimentsFilter = {
    event: {
      $in: [
        "experiment.start",
        "experiment.stop",
        "experiment.phase",
        "experiment.results",
      ] as const,
    },
    dateCreated: {
      $gte: startTime,
    },
  };

  const featuresFilter = {
    event: {
      $in: [
        "feature.publish",
        "feature.update",
        "feature.toggle",
        "feature.create",
        "feature.delete",
      ] as const,
    },
    dateCreated: {
      $gte: startTime,
    },
  };

  const experiments = await findAuditByEntityList(
    organization,
    "experiment",
    userWatches.experiments,
    experimentsFilter,
  );

  const features = await findAuditByEntityList(
    organization,
    "feature",
    userWatches.features,
    featuresFilter,
  );

  const all = experiments
    .concat(features)
    .sort((a, b) => b.dateCreated.getTime() - a.dateCreated.getTime());
  return all;
}

export function auditDetailsCreate<T>(
  post: T,
  context: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    post,
    context,
  });
}
export function auditDetailsUpdate<T>(
  pre: T,
  post: T,
  context: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    pre,
    post,
    context,
  });
}

export function auditDetailsDelete<T>(
  pre: T,
  context: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    pre,
    context,
  });
}

export type AuditLogConfig<Entity extends EntityType> = {
  entity: Entity;
  createEvent: EventTypes<Entity>;
  updateEvent: EventTypes<Entity>;
  deleteEvent: EventTypes<Entity>;
  autocreateEvent?: EventTypes<Entity>;
  detailsAllowlist?: readonly string[];
  // For details a flat allowlist can't express, e.g. one nested field.
  toAuditDetails?: (doc: object) => object;
  omitDetails?: boolean;
};

function getAuditDetailsDoc(
  doc: object,
  {
    detailsAllowlist,
    toAuditDetails,
  }: Pick<AuditLogConfig<EntityType>, "detailsAllowlist" | "toAuditDetails">,
): object {
  if (toAuditDetails) return toAuditDetails(doc);
  if (!detailsAllowlist) return doc;

  const source = doc as Record<string, unknown>;
  const filtered: Record<string, unknown> = {};

  detailsAllowlist.forEach((key) => {
    if (key in source) {
      filtered[key] = source[key];
    }
  });

  return filtered;
}

export function createModelAuditLogger<E extends EntityType>(
  config: AuditLogConfig<E>,
  getIdFromDoc: (doc: object) => string = (doc) =>
    (doc as { id: string; name?: string }).id,
) {
  return {
    async logCreate(context: ReqContext | ApiReqContext, doc: object) {
      try {
        await context.auditLog({
          entity: {
            object: config.entity,
            id: getIdFromDoc(doc),
            name:
              ("name" in doc && typeof doc.name === "string" && doc.name) || "",
          },
          event: config.createEvent,
          details: config.omitDetails
            ? ""
            : auditDetailsCreate(getAuditDetailsDoc(doc, config)),
        } as AuditInterfaceTemplate<E>);
      } catch (e) {
        context.logger.error(
          e,
          `Error creating audit log for ${config.createEvent}`,
        );
      }
    },

    async logUpdate(
      context: ReqContext | ApiReqContext,
      doc: object,
      newDoc: object,
      overrideEvent?: EventType,
    ) {
      const event = overrideEvent || config.updateEvent;
      try {
        await context.auditLog({
          entity: {
            object: config.entity,
            id: getIdFromDoc(doc),
            name:
              ("name" in newDoc &&
                typeof newDoc.name === "string" &&
                newDoc.name) ||
              "",
          },
          event,
          details: config.omitDetails
            ? ""
            : auditDetailsUpdate(
                getAuditDetailsDoc(doc, config),
                getAuditDetailsDoc(newDoc, config),
              ),
        } as AuditInterfaceTemplate<E>);
      } catch (e) {
        context.logger.error(e, `Error creating audit log for ${event}`);
      }
    },

    async logDelete(context: ReqContext | ApiReqContext, doc: object) {
      try {
        await context.auditLog({
          entity: {
            object: config.entity,
            id: getIdFromDoc(doc),
            name:
              ("name" in doc && typeof doc.name === "string" && doc.name) || "",
          },
          event: config.deleteEvent,
          details: config.omitDetails
            ? ""
            : auditDetailsDelete(getAuditDetailsDoc(doc, config)),
        } as AuditInterfaceTemplate<E>);
      } catch (e) {
        context.logger.error(
          e,
          `Error creating audit log for ${config.deleteEvent}`,
        );
      }
    },

    async logAutocreate(context: ReqContext | ApiReqContext, doc: object) {
      if (!config.autocreateEvent) return;
      try {
        await context.auditLog({
          entity: {
            object: config.entity,
            id: getIdFromDoc(doc),
            name:
              ("name" in doc && typeof doc.name === "string" && doc.name) || "",
          },
          event: config.autocreateEvent,
          details: config.omitDetails
            ? ""
            : auditDetailsCreate(getAuditDetailsDoc(doc, config)),
        } as AuditInterfaceTemplate<E>);
      } catch (e) {
        context.logger.error(
          e,
          `Error creating audit log for ${config.autocreateEvent}`,
        );
      }
    },
  };
}
