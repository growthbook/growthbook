import { Promise as BluebirdPromise } from "bluebird";
import { z } from "zod";
import { OrganizationInterface } from "shared/types/organization";
import { FeatureInterface } from "shared/types/feature";
import { ExperimentInterface } from "shared/types/experiment";
import { VercelInstallationNotFound } from "back-end/src/util/errors";
import { findVercelInstallationByOrganization } from "back-end/src/models/VercelNativeIntegrationModel";
import { APP_ORIGIN } from "back-end/src/util/secrets";
import { logger } from "back-end/src/util/logger";
import { fireSdkWebhook } from "back-end/src/jobs/sdkWebhooks";
import { ReqContextClass } from "back-end/src/services/context";
import { findSDKConnectionsById } from "back-end/src/models/SdkConnectionModel";
import { findOrganizationById } from "back-end/src/models/OrganizationModel";
import { fetch } from "back-end/src/util/http.util";

export const VERCEL_URL = "https://api.vercel.com";

export const VERCEL_CLIENT_ID = process.env.VERCEL_CLIENT_ID || "";
export const VERCEL_CLIENT_SECRET = process.env.VERCEL_CLIENT_SECRET || "";

const VERCEL_WEBHOOK_TOKEN_SECRET_NAME = (sdkConnectionId: string) =>
  `VERCEL_INTEGRATION_TOKEN_${sdkConnectionId}`;

export type VercelExperimentationItem = {
  id: string;
  slug: string;
  origin: string;
  category: "flag" | "experiment";
  name?: string;
  description?: string;
  isArchived?: boolean;
  createdAt?: number;
  updatedAt?: number;
};

export const getVercelSSOToken = async ({
  code,
  state,
}: {
  code: string;
  state: string;
}) => {
  const ret = await fetch(`${VERCEL_URL}/v1/integrations/sso/token`, {
    method: "POST",
    body: JSON.stringify({
      code,
      state,
      client_id: VERCEL_CLIENT_ID,
      client_secret: VERCEL_CLIENT_SECRET,
    }),
    headers: {
      "Content-Type": "application/json",
    },
  });

  if (!ret.ok)
    throw new Error(`Error fetching vercel SSO auth: ${await ret.text()}`);

  const data = await ret.json();

  if (!("id_token" in data) || typeof data.id_token !== "string")
    throw new Error("Invalid response!");

  return data.id_token;
};

const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

const accessTokenResponseValidator = z.object({
  access_token: z.string(),
  expires_in: z.number(),
});

const cachedAccessTokens = new Map<
  string,
  { token: string; expiresAt: number }
>();
const pendingAccessTokens = new Map<string, Promise<string>>();

const requestVercelAccessToken = async (installationId: string) => {
  const res = await fetch(`${VERCEL_URL}/v2/oauth/access_token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(
        `${VERCEL_CLIENT_ID}:${VERCEL_CLIENT_SECRET}`,
      ).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      installation_id: installationId,
    }).toString(),
  });

  if (!res.ok)
    throw new Error(
      `Error requesting Vercel access token for ${installationId}: ${await res.text()}`,
    );

  const { access_token, expires_in } = accessTokenResponseValidator.parse(
    await res.json(),
  );

  cachedAccessTokens.set(installationId, {
    token: access_token,
    expiresAt: Date.now() + expires_in * 1000,
  });

  return access_token;
};

// Short-lived (~1h) installation token, cached and de-duplicated per installation.
export const getVercelAccessToken = (
  installationId: string,
): Promise<string> => {
  const cached = cachedAccessTokens.get(installationId);
  if (cached && cached.expiresAt - Date.now() > TOKEN_REFRESH_MARGIN_MS)
    return Promise.resolve(cached.token);

  let pending = pendingAccessTokens.get(installationId);
  if (!pending) {
    pending = requestVercelAccessToken(installationId).finally(() =>
      pendingAccessTokens.delete(installationId),
    );
    pendingAccessTokens.set(installationId, pending);
  }
  return pending;
};

const getVercelInstallationData = async (
  organizationId: string,
  projectId: string,
) => {
  const { installationId, resources } =
    await findVercelInstallationByOrganization(organizationId);

  const resource = resources.find((r) => r.projectId === projectId);

  if (!resource) throw new Error("Invalid installation!");

  const { id: resourceId } = resource;

  const accessToken = await getVercelAccessToken(installationId);

  return { installationId, resourceId, accessToken };
};

const vercelFeatureExperimentationItem = ({
  id,
  archived: isArchived,
  id: slug,
  description,
  dateCreated,
  dateUpdated,
}: FeatureInterface): VercelExperimentationItem => ({
  id: `features:${id}`,
  slug,
  origin: `${APP_ORIGIN}/features/${id}`,
  category: "flag",
  isArchived,
  description,
  createdAt: dateCreated.getTime(),
  updatedAt: dateUpdated.getTime(),
});

const vercelExperimentExperimentationItem = ({
  id,
  archived: isArchived,
  trackingKey: slug,
  description,
  dateCreated,
  dateUpdated,
}: ExperimentInterface): VercelExperimentationItem => ({
  id: `experiment:${id}`,
  slug,
  origin: `${APP_ORIGIN}/experiment/${id}`,
  category: "experiment",
  isArchived,
  description,
  createdAt: dateCreated.getTime(),
  updatedAt: dateUpdated.getTime(),
});

const createVercelExperimentationItem = async ({
  experimentationItem,
  organization,
  projectId,
}: {
  experimentationItem: VercelExperimentationItem;
  organization: OrganizationInterface;
  projectId: string;
}) => {
  try {
    const { installationId, resourceId, accessToken } =
      await getVercelInstallationData(organization.id, projectId);

    const ret = await fetch(
      `${VERCEL_URL}/v1/installations/${installationId}/resources/${resourceId}/experimentation/items`,
      {
        method: "POST",
        body: JSON.stringify({
          items: [experimentationItem],
        }),
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
      },
    );

    if (!ret.ok)
      throw new Error(`Error creating vercel resource: ${await ret.text()}`);
  } catch (err) {
    if (!(err instanceof VercelInstallationNotFound))
      logger.error(err, `Error while creating vercel experimentation item`);
  }
};

export const createVercelExperimentationItemFromFeature = ({
  feature,
  organization,
}: {
  feature: FeatureInterface;
  organization: OrganizationInterface;
}) =>
  feature.project
    ? createVercelExperimentationItem({
        experimentationItem: vercelFeatureExperimentationItem(feature),
        organization,
        projectId: feature.project,
      })
    : undefined;

export const createVercelExperimentationItemFromExperiment = ({
  experiment,
  organization,
}: {
  experiment: ExperimentInterface;
  organization: OrganizationInterface;
}) =>
  experiment.project
    ? createVercelExperimentationItem({
        experimentationItem: vercelExperimentExperimentationItem(experiment),
        organization,
        projectId: experiment.project,
      })
    : undefined;

const updateVercelExperimentationItem = async ({
  experimentationItem,
  organization,
  projectId,
}: {
  experimentationItem: VercelExperimentationItem;
  organization: OrganizationInterface;
  projectId: string;
}) => {
  try {
    const { installationId, resourceId, accessToken } =
      await getVercelInstallationData(organization.id, projectId);

    const { id: _id, ...updatedItem } = experimentationItem;

    const ret = await fetch(
      `${VERCEL_URL}/v1/installations/${installationId}/resources/${resourceId}/experimentation/items/${experimentationItem.id}`,
      {
        method: "PATCH",
        body: JSON.stringify(updatedItem),
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
      },
    );

    if (!ret.ok)
      throw new Error(`Error updating vercel resource: ${await ret.text()}`);
  } catch (err) {
    if (!(err instanceof VercelInstallationNotFound))
      logger.error(err, "Error while creating vercel experimentation item");
  }
};

export const updateVercelExperimentationItemFromFeature = ({
  feature,
  organization,
}: {
  feature: FeatureInterface;
  organization: OrganizationInterface;
}) =>
  feature.project
    ? updateVercelExperimentationItem({
        experimentationItem: vercelFeatureExperimentationItem(feature),
        organization,
        projectId: feature.project,
      })
    : undefined;

export const updateVercelExperimentationItemFromExperiment = ({
  experiment,
  organization,
}: {
  experiment: ExperimentInterface;
  organization: OrganizationInterface;
}) =>
  experiment.project
    ? updateVercelExperimentationItem({
        experimentationItem: vercelExperimentExperimentationItem(experiment),
        organization,
        projectId: experiment.project,
      })
    : undefined;

const deleteVercelExperimentationItem = async ({
  experimentationItem,
  organization,
  projectId,
}: {
  experimentationItem: VercelExperimentationItem;
  organization: OrganizationInterface;
  projectId: string;
}) => {
  try {
    const { installationId, resourceId, accessToken } =
      await getVercelInstallationData(organization.id, projectId);

    const ret = await fetch(
      `${VERCEL_URL}/v1/installations/${installationId}/resources/${resourceId}/experimentation/items/${experimentationItem.id}`,
      {
        method: "DELETE",
        body: JSON.stringify({
          client_id: VERCEL_CLIENT_ID,
          client_secret: VERCEL_CLIENT_SECRET,
        }),
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
      },
    );

    if (!ret.ok)
      throw new Error(`Error deleting vercel resource: ${await ret.text()}`);
  } catch (err) {
    if (!(err instanceof VercelInstallationNotFound))
      logger.error(err, `Error while deleting vercel experimentation item`);
  }
};

export const deleteVercelExperimentationItemFromFeature = ({
  feature,
  organization,
}: {
  feature: FeatureInterface;
  organization: OrganizationInterface;
}) =>
  feature.project
    ? deleteVercelExperimentationItem({
        experimentationItem: vercelFeatureExperimentationItem(feature),
        organization,
        projectId: feature.project,
      })
    : undefined;

export const deleteVercelExperimentationItemFromExperiment = ({
  experiment,
  organization,
}: {
  experiment: ExperimentInterface;
  organization: OrganizationInterface;
}) =>
  experiment.project
    ? deleteVercelExperimentationItem({
        experimentationItem: vercelExperimentExperimentationItem(experiment),
        organization,
        projectId: experiment.project,
      })
    : undefined;

export const deleteVercelSdkWebhook = async (context: ReqContextClass) => {
  const webhooks =
    await context.models.sdkWebhooks.findAllSdkWebhooksByPayloadFormat(
      "vercelNativeIntegration",
    );

  await BluebirdPromise.each(webhooks, async (webhook) => {
    await context.models.webhookSecrets.deleteByKey(
      VERCEL_WEBHOOK_TOKEN_SECRET_NAME(webhook.sdks[0]),
    );

    await context.models.sdkWebhooks.deleteById(webhook.id);
  });
};

export const syncVercelSdkConnection = async (organization: string) => {
  const org = await findOrganizationById(organization);

  if (!org) throw new Error("Internal error: no org found");

  if (!org.isVercelIntegration) return;

  const nativeIntegration = await findVercelInstallationByOrganization(org.id);

  const context = new ReqContextClass({
    org,
    auditUser: null,
    role: "admin",
  });

  await BluebirdPromise.each(nativeIntegration.resources, async (resource) => {
    const sdkConnection = await findSDKConnectionsById(
      context,
      resource.sdkConnectionId,
    );

    if (!sdkConnection)
      throw new Error("Internal error: no sdk connection found");

    const webhooks =
      await context.models.sdkWebhooks.findAllSdkWebhooksByConnection(
        sdkConnection.id,
      );

    const webhook = webhooks.find(
      (w) =>
        w.managedBy?.type === "vercel" &&
        w.managedBy?.resourceId === resource.id,
    );

    if (!resource.protocolSettings?.experimentation?.edgeConfigId) {
      if (webhook) {
        await context.models.sdkWebhooks.deleteById(webhook.id);
        await context.models.webhookSecrets.deleteByKey(
          VERCEL_WEBHOOK_TOKEN_SECRET_NAME(sdkConnection.id),
        );
      }
    } else {
      if (!webhook) {
        // Drops the legacy long-lived token secret; the token is now added when the webhook fires.
        await context.models.webhookSecrets.deleteByKey(
          VERCEL_WEBHOOK_TOKEN_SECRET_NAME(sdkConnection.id),
        );

        const createdWebhook = await context.models.sdkWebhooks.create({
          ...context.models.sdkWebhooks.getDefaultCreateProps(sdkConnection.id),
          name: "Sync vercel integration edge config",
          endpoint: `${VERCEL_URL}/v1/installations/${nativeIntegration.installationId}/resources/${resource.id}/experimentation/edge-config`,
          payloadFormat: "vercelNativeIntegration",
          payloadKey: sdkConnection.key,
          httpMethod: "PUT",
          managedBy: {
            type: "vercel",
            resourceId: resource.id,
          },
        });

        // Webhook needs to fire after returning so that vercel
        // can be properly setup with the edge config enabled.
        // Otherwise, this may fire before vercel has finished its
        // edge configuration callback.
        setTimeout(async () => {
          try {
            await fireSdkWebhook(context, createdWebhook);
          } catch (err) {
            logger.error(err, "Error while firing webhook");
          }
        }, 1000);
      }
    }
  });
};
