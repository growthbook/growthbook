import { randomUUID } from "crypto";
import mongoose from "mongoose";
import omit from "lodash/omit";
import pick from "lodash/pick";
import intersection from "lodash/intersection";
import { z } from "zod";
import { isNotificationOnlyEvent } from "shared/events";
import { SlackIntegrationInterface } from "shared/types/slack-integration";
import { EventName } from "shared/types/events/base-types";
import {
  zodEventNamesEnum,
  isEventWebhookWildcard,
  EventNameOrWildcard,
  getWildcardPatternsForEvent,
} from "shared/validators";
import { OrganizationInterface } from "shared/types/organization";
import { logger } from "back-end/src/util/logger";
import { errorStringFromZodResult } from "back-end/src/util/validation";

const slackIntegrationSchema = new mongoose.Schema({
  id: {
    type: String,
    unique: true,
    required: true,
  },
  organizationId: {
    type: String,
    required: true,
  },
  name: {
    type: String,
    required: true,
  },
  description: {
    type: String,
    required: false,
  },
  dateCreated: {
    type: Date,
    required: true,
  },
  dateUpdated: {
    type: Date,
    required: true,
  },
  projects: {
    type: [String],
    required: true,
  },
  environments: {
    type: [String],
    required: true,
  },
  events: {
    type: [String],
    required: true,
    validate: {
      validator(value: unknown) {
        const eventNameOrWildcard = z
          .string()
          .refine(
            (val) =>
              zodEventNamesEnum.includes(val as never) ||
              isEventWebhookWildcard(val),
          );
        const result = z.array(eventNameOrWildcard).safeParse(value);

        if (!result.success) {
          const errorString = errorStringFromZodResult(result);
          logger.error({ error: errorString }, "Invalid Event name");
        }

        return result.success;
      },
    },
  },
  tags: {
    type: [String],
    required: true,
  },
  slackAppId: {
    type: String,
    required: true,
  },
  slackIncomingWebHook: {
    type: String,
    required: true,
  },
  slackSigningKey: {
    type: String,
    required: true,
  },
  linkedByUserId: {
    type: String,
    required: true,
  },
});

slackIntegrationSchema.index({ organizationId: 1 });

type SlackIntegrationDocument = mongoose.Document & SlackIntegrationInterface;

/**
 * Convert the Mongo document to a SlackIntegrationInterface by omitting Mongo default fields __v, _id
 * @param doc
 * @returns
 */
const toInterface = (
  doc: SlackIntegrationDocument,
): SlackIntegrationInterface =>
  omit(doc.toJSON<SlackIntegrationDocument>(), ["__v", "_id"]);

const SlackIntegrationModel = mongoose.model<SlackIntegrationInterface>(
  "SlackIntegration",
  slackIntegrationSchema,
);

// region Create

type CreateOptions = {
  organizationId: string;
  name: string;
  description: string;
  projects: string[];
  environments: string[];
  events: EventNameOrWildcard[];
  tags: string[];
  slackAppId: string;
  slackIncomingWebHook: string;
  slackSigningKey: string;
  linkedByUserId: string;
};

export const createSlackIntegration = async ({
  organizationId,
  name,
  description,
  projects,
  environments,
  events,
  tags,
  slackAppId,
  slackIncomingWebHook,
  slackSigningKey,
  linkedByUserId,
}: CreateOptions): Promise<SlackIntegrationInterface> => {
  const now = new Date();

  const doc = await SlackIntegrationModel.create({
    id: `sli-${randomUUID()}`,
    dateCreated: now,
    dateUpdated: now,
    organizationId,
    name,
    description,
    projects,
    environments,
    events,
    tags,
    slackAppId,
    slackSigningKey,
    slackIncomingWebHook,
    linkedByUserId,
  });

  return toInterface(doc);
};

// endregion Create

// region Read

export const getSlackIntegrations = async (
  organizationId: string,
): Promise<SlackIntegrationInterface[]> => {
  const docs = await SlackIntegrationModel.find({
    organizationId,
  });
  return docs.map(toInterface);
};

type GetOptions = {
  slackIntegrationId: string;
  organizationId: string;
};

/**
 * Retrieve a SlackIntegration
 * @param slackIntegrationId
 * @param organizationId
 */
export const getSlackIntegration = async ({
  slackIntegrationId,
  organizationId,
}: GetOptions): Promise<SlackIntegrationInterface | null> => {
  try {
    const doc = await SlackIntegrationModel.findOne({
      id: slackIntegrationId,
      organizationId,
    });
    return !doc ? null : toInterface(doc);
  } catch (e) {
    logger.error(e, "getSlackIntegration");
    return null;
  }
};

type GetForEventOptions = {
  organizationId: string;
  eventName: EventName;
  tags: string[];
  projects: string[];
};

/**
 * Filters by the following:
 *  eventName:
 *    If the integration's events includes the provided event, or
 *    if the integration does not specify events,
 *    it will be included.
 *  tags:
 *    If the integration's tags intersects with the integration's tags, or
 *    if the integration does not specify tags,
 *    it will be included.
 *  projects:
 *    If the integration's projects intersects with the integration's projects, or
 *    if the integration does not specify projects,
 *    it will be included.
 * @param organizationId
 * @param eventName
 * @param tags
 * @param projects
 */
export const getSlackIntegrationsForFilters = async ({
  organizationId,
  eventName,
  tags,
  projects,
}: GetForEventOptions): Promise<SlackIntegrationInterface[] | null> => {
  // Even an integration with no event filter, which otherwise gets everything.
  if (isNotificationOnlyEvent(eventName)) return [];
  const wildcardPatterns = getWildcardPatternsForEvent(eventName);
  const includesEvent = (slackIntegration: SlackIntegrationDocument) =>
    slackIntegration.events.length === 0 ||
    slackIntegration.events.includes(eventName) ||
    wildcardPatterns.some((w) => slackIntegration.events.includes(w));

  const includesTags = (slackIntegration: SlackIntegrationDocument) =>
    slackIntegration.tags.length === 0 ||
    intersection(slackIntegration.tags, tags).length > 0;

  const includesProjects = (slackIntegration: SlackIntegrationDocument) =>
    slackIntegration.projects.length === 0 ||
    intersection(slackIntegration.projects, projects).length > 0;

  try {
    const docs = await SlackIntegrationModel.find({
      organizationId,
    });

    return docs
      .filter(includesEvent)
      .filter(includesTags)
      .filter(includesProjects)
      .map(toInterface);
  } catch (e) {
    logger.error(e, "getSlackIntegrationsForEvent");
    return null;
  }
};

// endregion Read

// region Update

type UpdateOptions = {
  slackIntegrationId: string;
  organizationId: string;
};

type UpdateAttributes = {
  name: string;
  description: string;
  projects: string[];
  environments: string[];
  events: EventNameOrWildcard[];
  tags: string[];
  slackAppId: string;
  slackSigningKey: string;
  slackIncomingWebHook: string;
};

/**
 * Given a SlackIntegration.id, allows updating some properties
 * @param slackIntegrationId
 * @param organizationId
 * @param updates
 */
export const updateSlackIntegration = async (
  { slackIntegrationId, organizationId }: UpdateOptions,
  updates: UpdateAttributes,
): Promise<boolean> => {
  const result = await SlackIntegrationModel.updateOne(
    { id: slackIntegrationId, organizationId },
    {
      $set: {
        ...pick(updates, [
          "name",
          "description",
          "projects",
          "environments",
          "events",
          "tags",
          "slackAppId",
          "slackIncomingWebHook",
          "slackSigningKey",
        ]),
        dateUpdated: new Date(),
      },
    },
  );

  return result.modifiedCount === 1;
};

// endregion Update

// region Delete

type DeleteOptions = {
  slackIntegrationId: string;
  organizationId: string;
};

/**
 * Delete a Slack integration for an organization
 * @param slackIntegrationId
 * @param organizationId
 */
export const deleteSlackIntegration = async ({
  slackIntegrationId,
  organizationId,
}: DeleteOptions): Promise<boolean> => {
  const result = await SlackIntegrationModel.deleteOne({
    id: slackIntegrationId,
    organizationId,
  });

  return result.deletedCount === 1;
};

/**
 * Deletes Slack integrations where the provided project is the only project for that Slack integration
 * @param projectId
 * @param organization
 * @param user
 */
export const projectHasSlackIntegrations = async (
  organizationId: string,
  projectId: string,
): Promise<boolean> => {
  return !!(await SlackIntegrationModel.exists({
    organizationId,
    projects: [projectId],
  }));
};

export const deleteAllSlackIntegrationsForAProject = async ({
  projectId,
  organization,
}: {
  projectId: string;
  organization: OrganizationInterface;
}): Promise<void> => {
  const slackIntegrationsToDelete = await SlackIntegrationModel.find({
    organizationId: organization.id,
    projects: [projectId],
  });

  for (const slackIntegration of slackIntegrationsToDelete) {
    await slackIntegration.delete();
  }
};

type RemoveTagOptions = {
  organizationId: string;
  tag: string;
};

export const removeTagFromSlackIntegration = async ({
  organizationId,
  tag,
}: RemoveTagOptions): Promise<void> => {
  await SlackIntegrationModel.updateMany(
    { organizationId, tags: tag },
    {
      $pull: { tags: tag },
    },
  );
};

type RemoveProjectOptions = {
  organizationId: string;
  projectId: string;
};

export const removeProjectFromSlackIntegration = async ({
  organizationId,
  projectId,
}: RemoveProjectOptions) => {
  await SlackIntegrationModel.updateMany(
    { organizationId, projects: projectId },
    {
      $pull: { projects: projectId },
    },
  );
};

type RemoveEnvironmentOptions = {
  organizationId: string;
  envId: string;
};

export const removeEnvironmentFromSlackIntegration = async ({
  organizationId,
  envId,
}: RemoveEnvironmentOptions) => {
  await SlackIntegrationModel.updateMany(
    { organizationId, environments: envId },
    {
      $pull: { environments: envId },
    },
  );
};

// endregion Delete
