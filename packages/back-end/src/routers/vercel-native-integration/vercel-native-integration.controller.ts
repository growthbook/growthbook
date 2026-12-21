import crypto from "crypto";
import { Request, Response } from "express";
import { z } from "zod";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { v4 as uuidv4 } from "uuid";
import { ManagedBy } from "shared/validators";
import { isDemoDatasourceProject } from "shared/demo-datasource";
import { OrganizationInterface } from "shared/types/organization";
import {
  findVercelInstallationByInstallationId,
  VercelNativeIntegrationModel,
  Resource,
  VercelNativeIntegration,
} from "back-end/src/models/VercelNativeIntegrationModel";
import {
  addMemberToOrg,
  getOrganizationById,
} from "back-end/src/services/organizations";
import {
  createOrganization,
  updateOrganization,
  findOrganizationById,
} from "back-end/src/models/OrganizationModel";
import { createUser, getUserByEmail } from "back-end/src/models/UserModel";
import { ReqContextClass } from "back-end/src/services/context";
import { ReqContext } from "back-end/types/request";
import {
  getVercelSSOToken,
  syncVercelSdkConnection,
  deleteVercelSdkWebhook,
  VERCEL_CLIENT_ID,
} from "back-end/src/services/vercel-native-integration.service";
import {
  createSDKConnection,
  updateSdkConnectionsRemoveManagedBy,
} from "back-end/src/models/SdkConnectionModel";
import {
  PendingSSOConnectionCookie,
  SSOConnectionIdCookie,
  setIdTokenCookie,
} from "back-end/src/util/cookie";
import {
  getUserLoginPropertiesFromRequest,
  trackLoginForUser,
} from "back-end/src/services/users";
import {
  licenseInit,
  postCancelSubscriptionToLicenseServer,
  postNewVercelSubscriptionToLicenseServer,
} from "back-end/src/enterprise";
import {
  getLicenseMetaData,
  getUserCodesForOrg,
} from "back-end/src/services/licenseData";
import { getLicenseByKey } from "back-end/src/enterprise/models/licenseModel";
import { getEffectiveOrgLimits } from "back-end/src/services/plan-limits";
import { logger } from "back-end/src/util/logger";
import {
  userAuthenticationValidator,
  systemAuthenticationValidator,
  UpsertInstallationPayload,
  ProvisitionResource,
  UpdateResource,
  UpdateInstallation,
  BillingPlan,
} from "./vercel-native-integration.validators";

const STARTER_BILLING_PLAN: BillingPlan = {
  description: "Basic flags and experiments for solo devs and small teams",
  id: "starter-billing-plan",
  name: "Starter Plan",
  cost: "Free",
  paymentMethodRequired: false,
  scope: "installation",
  type: "subscription",
  details: [
    { label: "Feature Flags & Evaluations", value: "Unlimited" },
    { label: "Experiments", value: "Unlimited" },
    { label: "Projects", value: "Limit 1" },
    { label: "Seats", value: "Up to 3" },
  ],
};

function getProBillingPlan(perSeatCost: number): BillingPlan {
  const id =
    perSeatCost === 20 ? "pro-billing-plan" : `pro-billing-plan-${perSeatCost}`;
  return {
    description: "Full featured experimentation and growth platform",
    id,
    name: "Pro Plan",
    paymentMethodRequired: true,
    scope: "installation",
    type: "subscription",
    cost: `Starting at $${perSeatCost}/month`,
    details: [
      { label: "Feature Flags & Evaluations", value: "Unlimited" },
      { label: "Experiments", value: "Unlimited" },
      { label: "Projects", value: "Limit 3" },
      { label: "Seats", value: `$${perSeatCost}/seat/month` },
      {
        label: "Advanced Flags",
        value: "Safe Rollouts, pre-requisites, & more",
      },
      {
        label: "Advanced Experimentation",
        value: "Bandits, advanced metrics, & more",
      },
    ],
  };
}

const allBillingPlans = [
  STARTER_BILLING_PLAN,
  getProBillingPlan(20),
  getProBillingPlan(40),
] as const;

// Some plan IDs are legacy and should not be shown in the UI
const availableBillingPlans = [
  STARTER_BILLING_PLAN,
  getProBillingPlan(40),
] as const;

const VERCEL_JKWS_URL = "https://marketplace.vercel.com/.well-known/jwks";

const vercelJKWSKey = createRemoteJWKSet(new URL(VERCEL_JKWS_URL));

const getBearerToken = (req: Request) => {
  const authHeader = req.headers.authorization;

  if (authHeader) {
    const parts = authHeader.split(" ");
    if (parts.length === 2 && parts[0].toLowerCase() === "bearer") {
      return parts[1];
    }
  }

  return undefined;
};

const VERCEL_ISSUER = "https://marketplace.vercel.com";

// Vercel's user and system token schemas are both additionalProperties: false,
// so a user claim can only appear on a user token
const USER_CLAIMS = ["user_id", "user_role", "user_email"];

type VercelAuth =
  | ({ type: "user" } & z.infer<typeof userAuthenticationValidator>)
  | ({ type: "system" } & z.infer<typeof systemAuthenticationValidator>);

const verifyVercelToken = async (
  token: string,
): Promise<
  { status: "authenticated"; auth: VercelAuth } | { status: "error" }
> => {
  try {
    const verified = await jwtVerify(token, vercelJKWSKey, {
      issuer: VERCEL_ISSUER,
      audience: VERCEL_CLIENT_ID,
    });

    // The token's own claims decide this, never the caller's x-vercel-auth
    // header. Any user claim routes to the user validator, so a token that
    // carries one can never skip the role check by failing to parse
    if (USER_CLAIMS.some((claim) => claim in verified.payload))
      return {
        status: "authenticated",
        auth: { type: "user", ...userAuthenticationValidator.parse(verified) },
      };

    return {
      status: "authenticated",
      auth: {
        type: "system",
        ...systemAuthenticationValidator.parse(verified),
      },
    };
  } catch (_err) {
    return { status: "error" };
  }
};

const getOrgFromInstallationResource = async <T>(
  installationId: string,
  resourceId?: T,
): Promise<{
  org: OrganizationInterface;
  integration: VercelNativeIntegration;
  resource: T extends string ? Resource : undefined;
}> => {
  const integration =
    await findVercelInstallationByInstallationId(installationId);

  if (!integration) throw new Error("Invalid installation!");

  const resource = (() => {
    if (!resourceId) return;

    return integration.resources.find(({ id }) => id === resourceId);
  })();

  if (resourceId && !resource) {
    throw new Error(`Invalid resourceId: ${resourceId}`);
  }

  const org = await findOrganizationById(integration.organization);

  if (!org) throw new Error("Invalid installation!");

  // Vercel routes mount before the auth middleware that normally warms the
  // license cache; without this, paid orgs resolve as starter. Errors
  // propagate (like every other warm site) — a retryable failure beats
  // enforcing free-tier limits or minting admin members on a paid org.
  if (org.licenseKey) {
    await licenseInit(org, getUserCodesForOrg, getLicenseMetaData);
  }

  return {
    org,
    integration,
    resource: resource as T extends string ? Resource : undefined,
  };
};

const getContext = async ({
  installationId,
  resourceId,
  userEmail,
  res,
}: {
  installationId: string;
  resourceId?: string;
  userEmail?: string;
  res: Response;
}) => {
  const failed = (status: number, reason?: string) => {
    if (reason) res.status(status).type("text/plain").send(reason);
    else res.sendStatus(status);

    throw new Error("Authentication failed");
  };

  const { org, integration, resource } = await (async () => {
    try {
      return await getOrgFromInstallationResource(installationId, resourceId);
    } catch (err) {
      logger.warn(
        { err, installationId, resourceId },
        "Failed to load Vercel integration context",
      );
      return failed(401, err.message);
    }
  })();

  const user = userEmail ? await getUserByEmail(userEmail) : undefined;

  if (userEmail && !user) failed(400, "Invalid user!");

  // Org-admin by design; the caller's Vercel authority is checked in authContext
  const context = new ReqContextClass({
    org,
    auditUser: user
      ? {
          type: "dashboard",
          id: user.id,
          email: user.email,
          name: user.name || user.email,
        }
      : null,
    role: "admin",
  });

  const integrationModel = new VercelNativeIntegrationModel(context);

  return {
    context,
    org,
    user,
    integrationModel,
    integration,
    resource,
  };
};

const authContext = async (
  req: Request,
  res: Response,
  { requireAdmin = true }: { requireAdmin?: boolean } = {},
) => {
  const failed = (status: number, reason?: string) => {
    logger.warn(
      {
        status,
        reason,
        installationId: req.params.installation_id,
        resourceId: req.params.resource_id,
        authType: req.headers["x-vercel-auth"],
        hasAuthorizationHeader: Boolean(req.headers.authorization),
      },
      "Vercel request authentication failed",
    );

    if (reason) res.status(status).type("text/plain").send(reason);
    else res.sendStatus(status);

    throw new Error("Authentication failed");
  };

  const token = getBearerToken(req);

  if (!token) return failed(401, "Invalid credentials");

  const checkedAuth = await verifyVercelToken(token);

  if (checkedAuth.status === "error") return failed(401, "Invalid credentials");

  const { auth } = checkedAuth;

  // Vercel's USER role covers its read-only Billing and Viewer roles
  if (
    requireAdmin &&
    auth.type === "user" &&
    auth.payload.user_role !== "ADMIN"
  )
    return failed(403, "Insufficient permissions");

  const installationId = auth.payload.installation_id;

  if (!installationId) return failed(401, "Missing installation context");

  if (
    req.params.installation_id &&
    installationId !== req.params.installation_id
  )
    return failed(400, "Invalid request!");

  return getContext({
    installationId,
    resourceId: req.params.resource_id,
    userEmail: auth.type === "user" ? auth.payload.user_email : undefined,
    res,
  });
};

const findOrCreateUser = async (email: string, name?: string) => {
  const existingUser = await getUserByEmail(email);

  if (existingUser) return existingUser;

  return createUser({
    name: name || email.split("@")[0],
    email,
    password: crypto.randomBytes(18).toString("hex"),
  });
};

export async function upsertInstallation(req: Request, res: Response) {
  const token = getBearerToken(req);

  if (!token) return res.status(401).send("Invalid credentials");

  const checkedAuth = await verifyVercelToken(token);

  if (checkedAuth.status === "error" || checkedAuth.auth.type !== "user")
    return res.status(401).send("Invalid credentials");

  const authentication = checkedAuth.auth;

  if (authentication.payload.user_role !== "ADMIN")
    return res.status(403).send("Insufficient permissions");

  const payload = req.body as UpsertInstallationPayload;

  if (authentication.payload.installation_id !== req.params.installation_id)
    return res.status(400).send("Invalid request!");

  const user = await findOrCreateUser(
    payload.account.contact.email,
    payload.account.name,
  );

  const org = await createOrganization({
    email: payload.account.contact.email,
    userId: user.id,
    name:
      payload.account.name ||
      `Vercel installation ${authentication.payload.installation_id}`,
    isVercelIntegration: true,
    restrictLoginMethod: `vercel:${req.params.installation_id}`,
  });

  const context = new ReqContextClass({
    org,
    auditUser: null,
    user,
  });

  const integrationModel = new VercelNativeIntegrationModel(context);

  await integrationModel.create({
    installationId: authentication.payload.installation_id,
    upsertData: { payload, authentication: authentication.payload },
    resources: [],
  });

  return res.sendStatus(204);
}

export async function getInstallation(req: Request, res: Response) {
  const { integration } = await authContext(req, res, { requireAdmin: false });

  // billingPlan is not initially set.
  const billingPlan = allBillingPlans.find(
    ({ id }) => id === integration.billingPlanId,
  );

  return res.json({ billingPlan });
}

export async function updateInstallation(req: Request, res: Response) {
  const { integration, integrationModel, org, user } = await authContext(
    req,
    res,
  );

  const { billingPlanId } = req.body as UpdateInstallation;

  const billingPlan = allBillingPlans.find(({ id }) => id === billingPlanId);

  if (!billingPlan) return res.status(400).send("Invalid billing plan!");

  // Check if current billing plan is different from new plan
  if (integration.billingPlanId !== billingPlanId) {
    if (billingPlanId?.startsWith("pro-billing-plan")) {
      // The user is upgrading from the starter plan to the pro plan
      try {
        const result = await postNewVercelSubscriptionToLicenseServer(
          org,
          req.params.installation_id,
          user?.name || "",
        );
        await updateOrganization(org.id, { licenseKey: result.id });
      } catch (e) {
        throw new Error(
          `Unable to create new subscription. Reason: ${e.message} || "Unknown`,
        );
      }
    } else {
      // The user is downgrading from the pro plan to the starter plan
      try {
        const license = await getLicenseByKey(org.licenseKey || "");

        if (!license) {
          return res
            .status(404)
            .send(`Unable to locate license for org: ${org.id}`);
        }
        await postCancelSubscriptionToLicenseServer(license.id);
      } catch (e) {
        throw new Error(
          `Unable to cancel subscription. Reason: ${e.message} || "Unknown`,
        );
      }
    }
  }

  await integrationModel.update(integration, { billingPlanId });

  return res.send({ billingPlan });
}

export async function deleteInstallation(req: Request, res: Response) {
  const { context, integrationModel, integration, org } = await authContext(
    req,
    res,
  );

  if (integration.billingPlanId?.startsWith("pro-billing-plan")) {
    const license = await getLicenseByKey(org.licenseKey || "");

    if (!license) {
      return res.status(404).send(`Invalid license for org: ${org.id}`);
    }

    await postCancelSubscriptionToLicenseServer(license.id);
  }

  await removeManagedBy(context, { type: "vercel" });
  await integrationModel.deleteById(integration.id);

  await updateOrganization(
    org.id,
    {
      isVercelIntegration: false,
    },
    { restrictLoginMethod: 1 },
  );

  //MKTODO: Remove the finalized: true before we ship this to production
  return res.status(200).send({ finalized: true });
}

export async function provisionResource(req: Request, res: Response) {
  const { user, org, context, integrationModel, integration } =
    await authContext(req, res);

  const {
    externalId: _externalId,
    billingPlanId,
    ...payload
  } = req.body as ProvisitionResource;

  const billingPlan = allBillingPlans.find(({ id }) => id === billingPlanId);

  if (!billingPlan) return res.status(400).send("Invalid billing plan!");

  if (
    !integration.billingPlanId &&
    billingPlanId?.startsWith("pro-billing-plan") &&
    // A limit-rejected retry re-enters here; the key from the first attempt
    // means the subscription already exists
    !org.licenseKey
  ) {
    // The installation doesn't have a billing plan yet, so we need to create a new one
    try {
      // Get fresh org with updated name
      const updatedOrg = await getOrganizationById(org.id);

      if (!updatedOrg) {
        throw new Error("Organization not found");
      }
      const result = await postNewVercelSubscriptionToLicenseServer(
        updatedOrg,
        req.params.installation_id,
        user?.name || "",
      );
      await updateOrganization(org.id, { licenseKey: result.id });
      // Keep the in-memory org in sync so the limit checks below see the
      // new pro plan (context holds this same reference)
      org.licenseKey = result.id;
    } catch (e) {
      throw new Error(
        `Unable to create new subscription. Reason: ${e.message} || "Unknown`,
      );
    }
  }

  // Each resource creates a project. Check the limit after the subscription
  // step (so a first-time pro provision resolves its new license) but before
  // persisting the billing plan or creating the resource, with a message
  // that's actionable inside Vercel's UI.
  const maxProjects = context.limits.getMaxProjects();
  if (maxProjects !== null) {
    const projects = await context.getProjects();
    const projectCount = projects.filter(
      (p) =>
        !isDemoDatasourceProject({ projectId: p.id, organizationId: org.id }),
    ).length;
    if (projectCount >= maxProjects) {
      return res
        .status(400)
        .send(
          `Your GrowthBook plan supports ${maxProjects} project${
            maxProjects === 1 ? "" : "s"
          }. Upgrade your GrowthBook billing plan in Vercel to add more resources.`,
        );
    }
  }

  if (!integration.billingPlanId) {
    // Persist only after the limit check so a rejected provision stays
    // retryable with a different billing plan
    await integrationModel.update(integration, {
      billingPlanId,
    });
  }

  const resourceId = uuidv4();

  const managedBy = {
    type: "vercel",
    resourceId,
  } as const;

  const project = await context.models.projects.create({
    name: payload.name,
    managedBy,
  });

  const sdkConnection = await createSDKConnection(context, {
    organization: org.id,
    name: payload.name,
    languages: ["nextjs"],
    environment: "production",
    includeVisualExperiments: false,
    includeDraftExperiments: true,
    includeRuleIds: true,
    includeRedirectExperiments: false,
    includeExperimentNames: true,
    hashSecureAttributes: false,
    projects: [project.id],
    encryptPayload: false,
    includeProjectIdInMetadata: false,
    includeCustomFieldsInMetadata: false,
    allowedCustomFieldsInMetadata: [],
    includeTagsInMetadata: false,
    managedBy,
  });

  const resource: Resource = {
    ...payload,
    id: resourceId,
    secrets: [{ name: "GROWTHBOOK_CLIENT_KEY", value: sdkConnection.key }],
    status: "ready",
    projectId: project.id,
    sdkConnectionId: sdkConnection.id,
  };

  await integrationModel.update(integration, {
    resources: [...integration.resources, resource],
  });

  await syncVercelSdkConnection(org.id);

  return res.json(resource);
}

export async function getResource(req: Request, res: Response) {
  const { resource } = await authContext(req, res, { requireAdmin: false });

  if (!resource) return res.status(400).send("Resource not found!");

  return res.json(resource);
}

export async function updateResource(req: Request, res: Response) {
  const { org, integrationModel, integration, resource } = await authContext(
    req,
    res,
  );

  if (!resource) return res.status(400).send("Resource not found!");

  const payload = req.body as UpdateResource;

  const updatedResource = {
    ...resource,
    ...payload,
  };

  await integrationModel.update(integration, {
    resources: integration.resources.map((r) =>
      r.id === resource.id ? updatedResource : r,
    ),
  });

  await syncVercelSdkConnection(org.id);

  return res.json(updatedResource);
}

export async function getPlans(req: Request, res: Response) {
  const { integration } = await authContext(req, res, { requireAdmin: false });

  const plans = [...availableBillingPlans];

  // Make sure the current plan (if set) is included in the list
  if (integration) {
    const existingBillingPlan = allBillingPlans.find(
      ({ id }) => id === integration.billingPlanId,
    );
    if (existingBillingPlan) {
      const alreadyIncluded = plans.find(
        ({ id }) => id === existingBillingPlan.id,
      );
      if (!alreadyIncluded) {
        plans.unshift(existingBillingPlan);
      }
    }
  }

  return res.json({
    plans,
  });
}

async function removeManagedBy(
  context: ReqContext,
  managedBy: Partial<ManagedBy>,
) {
  await updateSdkConnectionsRemoveManagedBy(context, managedBy);
  await context.models.projects.removeManagedBy(managedBy);
}

export async function deleteResource(req: Request, res: Response) {
  const { context, integrationModel, integration, resource } =
    await authContext(req, res);

  if (!resource) return res.status(400).send("Resource not found!");

  await removeManagedBy(context, { type: "vercel", resourceId: resource.id });

  await integrationModel.update(integration, {
    resources: integration.resources.filter((r) => r.id !== resource.id),
  });

  await deleteVercelSdkWebhook(context);

  return res.sendStatus(204);
}

export async function getProducts(req: Request, res: Response) {
  const token = getBearerToken(req);
  if (!token) return res.status(401).send("Invalid credentials");

  let installationId: string | undefined;
  try {
    const { payload } = await jwtVerify(token, vercelJKWSKey, {
      issuer: VERCEL_ISSUER,
      audience: VERCEL_CLIENT_ID,
    });
    installationId =
      typeof payload["installation_id"] === "string"
        ? payload["installation_id"]
        : undefined;
  } catch {
    return res.status(401).send("Invalid credentials");
  }

  const slug = req.params.slug;
  if (!slug) return res.status(400).send("Invalid request!");

  if (!installationId) {
    return res.json({ plans: availableBillingPlans });
  }

  try {
    const integration =
      await findVercelInstallationByInstallationId(installationId);
    const existingBillingPlan = allBillingPlans.find(
      ({ id }) => id === integration.billingPlanId,
    );
    if (!existingBillingPlan) {
      return res.json({ plans: availableBillingPlans });
    }
    const additionalProjectBillingPlan: BillingPlan = {
      ...existingBillingPlan,
      name: "Add GrowthBook Project to your existing plan",
      description: "",
      cost: "",
    };
    return res.json({ plans: [additionalProjectBillingPlan] });
  } catch {
    return res.json({ plans: availableBillingPlans });
  }
}

export async function postVercelIntegrationSSO(req: Request, res: Response) {
  const { code, state, resourceId } = req.body;

  const token = await getVercelSSOToken({
    code: String(code),
    state: String(state),
  });

  const checkedToken = await verifyVercelToken(token);

  if (checkedToken.status === "error" || checkedToken.auth.type !== "user")
    return res.status(400).send("Invalid authentication token!");

  const {
    auth: {
      payload: { user_email: userEmail, installation_id: installationId },
    },
  } = checkedToken;

  const vercelInstallation =
    await findVercelInstallationByInstallationId(installationId);

  if (!vercelInstallation)
    return res
      .status(400)
      .send(
        `Could not find installation for installationId: ${installationId}`,
      );

  const { org, resource } = await getOrgFromInstallationResource(
    installationId,
    resourceId,
  );

  const user = await findOrCreateUser(userEmail);

  // This is idempotent. Vercel orgs are stamped free at creation (all-admin);
  // experimenter only applies once the plan supports roles.
  await addMemberToOrg({
    organization: org,
    userId: user.id,
    role: getEffectiveOrgLimits(org).orgSupportsRoles()
      ? "experimenter"
      : "admin",
    projectRoles: [],
    managedByIdp: false,
    environments: [],
    limitAccessByEnvironment: false,
  });

  const trackingProperties = getUserLoginPropertiesFromRequest(req);
  trackLoginForUser({
    ...trackingProperties,
    email: userEmail,
  });

  SSOConnectionIdCookie.setValue(`vercel:${installationId}`, req, res);
  PendingSSOConnectionCookie.setValue("", req, res);
  setIdTokenCookie(token, req, res);

  res.send({
    organizationId: org.id,
    ...(resource ? { projectId: resource.projectId } : {}),
  });
}
