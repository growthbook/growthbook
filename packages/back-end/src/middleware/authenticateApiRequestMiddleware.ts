import { Request, Response, NextFunction, RequestHandler } from "express";
import asyncHandler from "express-async-handler";
import {
  getRolePermissions,
  hasPermission,
  hasSuperAdminPermission,
} from "shared/permissions";
import { isOAuthClientAllowed } from "shared/util";
import { SuperAdmin, SuperAdminPermission } from "shared/validators";
import {
  EventUserLoggedIn,
  EventUserRequestedBy,
} from "shared/types/events/event-types";
import {
  OrganizationInterface,
  Permission,
  UserPermissions,
} from "shared/types/organization";
import { ApiKeyInterface, ApiKeyWithRole } from "shared/types/apikey";
import { TeamInterface } from "shared/types/team";
import { licenseInit } from "back-end/src/enterprise";
import { ApiRequestLocals } from "back-end/types/api";
import {
  getContextFromReq,
  getOrganizationById,
} from "back-end/src/services/organizations";
import { getCustomLogProps } from "back-end/src/util/logger";
import { BadRequestError, suspendedMessage } from "back-end/src/util/errors";
import {
  apiKeyEventUser,
  isApiKeyForUserInOrganization,
  dangerousLookupOrganizationByApiKey,
  REQUESTED_BY_HEADER,
  resolveRequestedByFor,
} from "back-end/src/util/api-key.util";
import {
  getKeyPermissionsForRequest,
  getPersonalAccessTokenPermissions,
  getUserPermissions,
} from "back-end/src/util/organization.util";
import { getUserById, getUserByEmail } from "back-end/src/models/UserModel";
import {
  getLicenseMetaData,
  getUserCodesForOrg,
} from "back-end/src/services/licenseData";
import { ReqContextClass } from "back-end/src/services/context";
import { TeamModel } from "back-end/src/models/TeamModel";
import { ProjectModel } from "back-end/src/models/ProjectModel";
import { ApiKeyModel } from "back-end/src/models/ApiKeyModel";
import { OAuthGrantModel } from "back-end/src/models/OAuthGrantModel";
import {
  _dangerousUseSuperAdminToken,
  SUPER_ADMIN_TOKEN_PREFIX,
} from "back-end/src/models/SuperAdminTokenModel";
import {
  DISABLE_LEGACY_PROXY_SUPER_ADMIN_PAT,
  IS_CLOUD,
} from "back-end/src/util/secrets";
import {
  isCrossOrgRequest,
  isProxyLoadReport,
  isProxyTokenRequest,
} from "back-end/src/util/superAdminRequests";
import { getAuthConnection, processJWT } from "back-end/src/services/auth";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import {
  getRequestSource,
  runAsRequestSource,
} from "back-end/src/services/growthbook";

export default function authenticateApiRequestMiddleware(
  req: Request & ApiRequestLocals,
  res: Response & { log: Request["log"] },
  next: NextFunction,
) {
  // Get secret key from Authorization header and store in req
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    return res.status(400).json({
      message: "Missing Authorization header",
    });
  }

  const [scheme, value] = authHeader.split(" ");
  if (scheme !== "Bearer" && scheme !== "Basic") {
    return res.status(400).json({
      message: "Must use either a Bearer or Basic authentication scheme",
    });
  }

  if (!value) {
    return res.status(400).json({
      message: "Missing API key in Authorization header",
    });
  }

  // Detect JWTs by their three-segment base64url shape. API keys are a single
  // opaque string, so this split is a cheap classifier.
  if (scheme === "Bearer" && value.trim().split(".").length === 3) {
    return authenticateWithJwt(req, res, next);
  }

  return authenticateWithApiKey(req, res, next, scheme, value);
}

function authenticateWithJwt(
  req: Request & ApiRequestLocals,
  res: Response & { log: Request["log"] },
  next: NextFunction,
) {
  const authReq = req as AuthRequest & ApiRequestLocals;
  const jwtMiddleware = getAuthConnection().middleware as RequestHandler;
  // Express's RequestHandler generics (ParamsDictionary) don't unify with
  // AuthRequest's `params: unknown` under stricter TS checkers (tsgo),
  // so launder through Request to keep the call signature happy.
  const reqAsExpress = req as Request;

  // Wrap processJWT with asyncHandler so any rejected promise from the async
  // middleware is forwarded to next(err) instead of becoming an unhandled
  // rejection that hangs the request. Mirrors how app.ts mounts processJWT.
  const wrappedProcessJWT = asyncHandler(
    processJWT as unknown as RequestHandler,
  );

  runMiddleware(jwtMiddleware, reqAsExpress, res)
    .then(() => {
      if (res.headersSent) return;
      return runMiddleware(wrappedProcessJWT, reqAsExpress, res);
    })
    .then(async () => {
      // processJWT may have responded (e.g. 403 for missing org access) —
      // skip the rest of the pipeline in that case.
      if (res.headersSent) return;

      const context = getContextFromReq(authReq);

      const eventAudit: EventUserLoggedIn = {
        type: "dashboard",
        id: authReq.userId || "",
        email: authReq.email || "",
        name: authReq.name || "",
      };

      req.apiKey = "";
      const dbUser = authReq.currentUser
        ? await getUserById(authReq.currentUser.id)
        : null;
      // processJWT may have demoted super admin for this login; the stored value must not restore it
      req.user = dbUser
        ? { ...dbUser, superAdmin: authReq.superAdmin ?? false }
        : undefined;
      req.organization = context.org;
      req.eventAudit = eventAudit;
      req.audit = async (data) => {
        await context.auditLog(data);
      };
      req.context = context;
      req.isJwtAuth = true;

      // Permission checks for JWT requests mirror the internal-app behavior:
      // resolve the user's permissions from their org membership + teams.
      req.checkPermissions = (
        permission: Permission,
        project?: string | (string | undefined)[] | undefined,
        envs?: string[] | Set<string>,
      ) => {
        let checkProjects: (string | undefined)[];
        if (Array.isArray(project)) {
          checkProjects = project.length > 0 ? project : [undefined];
        } else {
          checkProjects = [project];
        }

        const userPermissions = getUserPermissions(
          {
            id: authReq.userId || "",
            superAdmin: authReq.superAdmin,
          },
          context.org,
          authReq.teams,
          authReq.restrictedProjects,
        );

        for (const p of checkProjects) {
          if (
            !hasPermission(
              userPermissions,
              permission,
              p,
              envs ? [...envs] : undefined,
            )
          ) {
            throw new Error(
              "You do not have permission to complete that action.",
            );
          }
        }
      };

      res.log = req.log = req.log.child(getCustomLogProps(req as Request));

      await licenseInit(context.org, getUserCodesForOrg, getLicenseMetaData);

      runAsRequestSource(getRequestSource(req), next);
    })
    .catch((e) => {
      if (res.headersSent) return;
      res.status(401).json({
        message: e.message || "Authentication failed",
      });
    });
}

function runMiddleware(
  middleware: RequestHandler,
  req: Request,
  res: Response,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (err?: unknown) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve();
    };

    // Some middlewares respond and return without calling next (e.g. processJWT
    // sending a 403 for org-membership failures). Settle on response lifecycle
    // events too, so the promise — and the req/res/next closures it captures —
    // doesn't dangle.
    res.once("finish", () => settle());
    res.once("close", () => settle());

    middleware(req, res, (err) => settle(err));
  });
}

function authenticateWithApiKey(
  req: Request & ApiRequestLocals,
  res: Response & { log: Request["log"] },
  next: NextFunction,
  scheme: string,
  value: string,
) {
  const xOrganizationHeader = req.headers["x-organization"] as string;

  // If using Basic scheme, need to base64 decode and extract the username
  const secretKey =
    scheme === "Basic"
      ? Buffer.from(value.trim(), "base64").toString("ascii").split(":")[0]
      : value.trim();

  if (secretKey.startsWith(SUPER_ADMIN_TOKEN_PREFIX)) {
    return authenticateWithSuperAdminToken(req, res, next, secretKey);
  }

  // Lookup organization by secret key and store in req
  dangerousLookupOrganizationByApiKey(secretKey)
    .then(async (apiKeyDoc) => {
      const { organization, secret, id, userId, role, disabled, expiresAt } =
        apiKeyDoc;
      if (!secret) {
        throw new Error(
          "Must use a Secret API Key for this request, SDK Endpoint key given instead.",
        );
      }
      // Record usage before the disabled check so operators deleting a disabled
      // key can see whether something out there is still trying to use it.
      ApiKeyModel.dangerousRecordUsageByKey(secretKey, organization).catch(
        (err) => {
          req.log.warn({ err, apiKeyId: id }, "Failed to record API key usage");
        },
      );
      if (disabled) {
        throw new Error("This API key has been disabled");
      }
      // Expiry is enforced at lookup; this lets clients warn before it lands.
      if (expiresAt && !apiKeyDoc.oauthClientId) {
        res.set(
          "X-GrowthBook-Key-Expires-At",
          new Date(expiresAt).toISOString(),
        );
      }
      // Likewise for a rotated key's replaced secret, during its grace period.
      if (
        apiKeyDoc.previousKey === secretKey &&
        apiKeyDoc.previousKeyExpiresAt
      ) {
        res.set(
          "X-GrowthBook-Secret-Expires-At",
          new Date(apiKeyDoc.previousKeyExpiresAt).toISOString(),
        );
      }
      req.apiKey = id || "";
      let legacyProxyAccess = false;

      // If it's a personal access token API key, store the user ID in req
      if (userId) {
        req.user = (await getUserById(userId)) || undefined;
        if (!req.user) {
          throw new Error("Could not find user attached to this API key");
        }
        if (req.user.suspended) {
          return res
            .status(403)
            .json({ message: suspendedMessage("Your account") });
        }
        // A user's tokens never carry their super admin access; that takes a
        // super admin token. Deprecated exception: a self-hosted GrowthBook
        // Proxy set up with a super admin's token keeps the requests it
        // makes, in MULTI_ORG mode or in an org they aren't in.
        legacyProxyAccess =
          !IS_CLOUD &&
          !DISABLE_LEGACY_PROXY_SUPER_ADMIN_PAT &&
          !apiKeyDoc.scoped &&
          !apiKeyDoc.oauthClientId &&
          !apiKeyDoc.isVisualEditorKey &&
          hasSuperAdminPermission(req.user.superAdmin, "impersonate") &&
          isProxyTokenRequest(req);
        req.user = {
          ...req.user,
          superAdmin: legacyProxyAccess ? ["impersonate"] : false,
        };
      }

      let asOrg = organization;
      if (xOrganizationHeader) {
        // A member consented for one org; don't let a super admin's token leave it.
        if (apiKeyDoc.oauthClientId && xOrganizationHeader !== organization) {
          throw new Error(
            "OAuth access tokens can only access the organization they were issued for",
          );
        }
        if (!hasSuperAdminPermission(req.user?.superAdmin, "impersonate")) {
          throw new Error(
            "Personal access tokens can't use the x-organization header. Use a super admin token with the impersonate permission instead.",
          );
        } else {
          asOrg = xOrganizationHeader;
        }
      }

      // Organization for key
      const org = await getOrganizationById(asOrg);
      if (!org) {
        if (xOrganizationHeader) {
          throw new Error(
            `Could not find organization from x-organization header: ${xOrganizationHeader}`,
          );
        } else {
          throw new Error(
            "Could not find organization attached to this API key",
          );
        }
      }
      req.organization = org;

      // Only when the request leaned on it, so a super admin's ordinary use
      // of their own token isn't flagged.
      if (
        legacyProxyAccess &&
        (req.query.multiOrg ||
          asOrg !== organization ||
          !isApiKeyForUserInOrganization(apiKeyDoc, org))
      ) {
        req.log.warn(
          { apiKeyId: id },
          "DEPRECATED: a personal access token used its owner's super admin access for the GrowthBook Proxy. Replace the proxy's SECRET_API_KEY with a super admin token; this will stop working in a future release.",
        );
        res.set("Deprecation", "true");
      }

      // Both settings revoke matching tokens immediately, without touching the stored docs.
      if (apiKeyDoc.oauthClientId) {
        if (
          !isOAuthClientAllowed(org, apiKeyDoc.officialClientForOrg ?? null)
        ) {
          throw new Error(
            "This organization does not allow this OAuth application",
          );
        }
        // Teardown marks the grant revoked before disabling tokens, so a token orphaned midway still fails here.
        if (
          !userId ||
          !(await OAuthGrantModel.dangerousIsActive(
            organization,
            apiKeyDoc.oauthClientId,
            userId,
          ))
        ) {
          throw new Error("This OAuth authorization has been revoked");
        }
      } else if (userId && org.settings?.disablePersonalAccessTokens) {
        throw new Error(
          "Personal access tokens are disabled for this organization",
        );
      }

      if (
        org.suspended &&
        !hasSuperAdminPermission(req.user?.superAdmin, "impersonate")
      ) {
        return res.status(403).json({
          message:
            "This account has been suspended. Please contact support@growthbook.io for assistance.",
        });
      }

      // If it's a user API key, verify that the user is part of the organization
      // This is important to check in the event that a user leaves an organization, the member list is updated, and the user's API keys are orphaned
      if (
        userId &&
        !hasSuperAdminPermission(req.user?.superAdmin, "impersonate") &&
        !isApiKeyForUserInOrganization(apiKeyDoc, org)
      ) {
        throw new Error("Could not find user attached to this API key");
      }

      let requestedBy: EventUserRequestedBy | null = null;
      try {
        requestedBy = await resolveRequestedByFor(
          req.headers[REQUESTED_BY_HEADER],
          userId ? null : apiKeyDoc,
          org,
          { byId: getUserById, byEmail: getUserByEmail },
        );
      } catch (e) {
        if (!(e instanceof BadRequestError)) throw e;
        return res.status(400).json({ message: e.message });
      }

      const [teams, restrictedProjects] = await Promise.all([
        TeamModel.dangerousGetTeamsForOrganization(org.id),
        ProjectModel.dangerousGetRestrictedProjectIds(org.id),
      ]);

      const keyPermissions = getKeyPermissionsForRequest({
        apiKey: apiKeyDoc,
        requesterId: requestedBy?.id ?? null,
        org,
        teams,
        restrictedProjects,
      });
      const eventAudit = apiKeyEventUser({
        apiKeyId: id || "unknown",
        key: apiKeyDoc,
        owner: userId && req.user ? req.user : null,
        requester: requestedBy,
      });

      req.context = new ReqContextClass({
        org,
        auditUser: eventAudit,
        teams,
        user: req.user,
        role: role,
        apiKey: id,
        apiKeyData: apiKeyDoc,
        req,
        restrictedProjects,
        userPermissions: keyPermissions,
      });

      // Check permissions for user API keys
      req.checkPermissions = (
        permission: Permission,
        project?: string | (string | undefined)[] | undefined,
        envs?: string[] | Set<string>,
      ) => {
        let checkProjects: (string | undefined)[];
        if (Array.isArray(project)) {
          checkProjects = project.length > 0 ? project : [undefined];
        } else {
          checkProjects = [project];
        }

        for (const p of checkProjects) {
          verifyApiKeyPermission({
            apiKey: apiKeyDoc,
            permission,
            organization: org,
            project: p,
            environments: envs ? [...envs] : undefined,
            teams,
            superAdmin: req.user?.superAdmin,
            restrictedProjects,
            keyPermissions,
          });
        }
      };

      // Add user info to logger
      res.log = req.log = req.log.child(getCustomLogProps(req as Request));

      req.eventAudit = eventAudit;

      // Add audit method to req
      req.audit = async (data) => {
        await req.context.auditLog(data);
      };

      // init license for org if it exists
      await licenseInit(org, getUserCodesForOrg, getLicenseMetaData);

      // Continue to the actual request handler
      runAsRequestSource(getRequestSource(req), next);
    })
    .catch((e) => {
      res.status(401).json({
        message: e.message,
      });
    });
}

// A super admin token isn't tied to a user or an organization. With an
// X-Organization header it can read that org. Without one it can only make
// the instance-wide requests. A token with only the `proxy` permission is
// limited further, to the requests a GrowthBook Proxy makes.
function authenticateWithSuperAdminToken(
  req: Request & ApiRequestLocals,
  res: Response & { log: Request["log"] },
  next: NextFunction,
  secretKey: string,
) {
  const xOrganizationHeader = req.headers["x-organization"] as string;

  _dangerousUseSuperAdminToken(secretKey)
    .then(async (token) => {
      // A token isn't tied to its creator: suspending them leaves it working,
      // so it has to be deleted separately
      // `proxy` acts as `impersonate`, but only on the proxy's own requests
      const proxyAccess =
        token.permissions.includes("proxy") && isProxyTokenRequest(req);
      const permissions: SuperAdminPermission[] = token.permissions.filter(
        (p) => p !== "proxy",
      );
      if (proxyAccess) permissions.push("impersonate");
      // Only so `validateIsSuperUserRequest` can check the token's permissions
      const user = {
        id: token.id,
        name: token.description,
        email: "",
        verified: true,
        superAdmin: permissions,
      };
      const eventAudit = apiKeyEventUser({
        apiKeyId: token.id,
        key: token,
        owner: null,
        requester: null,
      });
      req.apiKey = token.id;
      req.user = user;
      req.isSuperAdminToken = true;
      req.eventAudit = eventAudit;

      if (!xOrganizationHeader) {
        if (!isCrossOrgRequest(req)) {
          return res.status(400).json({
            message:
              "This request requires an X-Organization header when using a super admin token",
          });
        }
        res.log = req.log = req.log.child(getCustomLogProps(req as Request));
        return runAsRequestSource(getRequestSource(req), next);
      }

      if (!hasSuperAdminPermission(permissions, "impersonate")) {
        throw new Error(
          "This super admin token needs the impersonate permission to make this request with the x-organization header",
        );
      }
      const org = await getOrganizationById(xOrganizationHeader);
      if (!org) {
        throw new Error(
          `Could not find organization from x-organization header: ${xOrganizationHeader}`,
        );
      }
      req.organization = org;

      const teams = await TeamModel.dangerousGetTeamsForOrganization(org.id);
      // Read-only in every org, like an org's own read-only API key but with
      // no project restrictions. Writes would need an identity that scheduled
      // work and ownership can point back to, which a token doesn't have.
      // The one exception: a proxy reporting which uploads it loaded, which
      // takes publish access to the saved group and creates nothing to own.
      const apiKeyDoc: ApiKeyInterface = {
        id: token.id,
        key: "",
        secret: true,
        role: proxyAccess && isProxyLoadReport(req) ? "admin" : "readonly",
        organization: org.id,
        description: token.description,
        dateCreated: token.dateCreated,
        dateUpdated: token.dateCreated,
        limitAccessByEnvironment: false,
        environments: [],
      };

      req.context = new ReqContextClass({
        org,
        auditUser: eventAudit,
        teams,
        role: apiKeyDoc.role,
        apiKey: token.id,
        apiKeyData: apiKeyDoc,
        req,
      });

      req.checkPermissions = (
        permission: Permission,
        project?: string | (string | undefined)[] | undefined,
        envs?: string[] | Set<string>,
      ) => {
        const projects = Array.isArray(project)
          ? project.length > 0
            ? project
            : [undefined]
          : [project];
        for (const p of projects) {
          verifyApiKeyPermission({
            apiKey: apiKeyDoc,
            permission,
            organization: org,
            project: p,
            environments: envs ? [...envs] : undefined,
            teams,
            superAdmin: false,
          });
        }
      };

      res.log = req.log = req.log.child(getCustomLogProps(req as Request));
      req.audit = async (data) => {
        await req.context.auditLog(data);
      };
      await licenseInit(org, getUserCodesForOrg, getLicenseMetaData);
      runAsRequestSource(getRequestSource(req), next);
    })
    .catch((e) => {
      res.status(401).json({ message: e.message });
    });
}

function doesUserHavePermission(
  org: OrganizationInterface,
  permission: Permission,
  apiKeyDoc: ApiKeyInterface,
  teams: TeamInterface[],
  superAdmin: SuperAdmin | undefined,
  restrictedProjects: string[],
  project?: string,
  envs?: string[],
): boolean {
  try {
    const userId = apiKeyDoc.userId;
    if (!userId) {
      return false;
    }

    // Generate full list of permissions for the user, capped by a scoped PAT
    const userPermissions = getPersonalAccessTokenPermissions(
      apiKeyDoc,
      { id: userId, superAdmin },
      org,
      teams,
      restrictedProjects,
    );

    // Check if the user has the permission
    return hasPermission(userPermissions, permission, project, envs);
  } catch (e) {
    return false;
  }
}

type VerifyApiKeyPermissionOptions = {
  apiKey: ApiKeyInterface;
  permission: Permission;
  organization: OrganizationInterface;
  project?: string;
  environments?: string[];
  teams: TeamInterface[];
  superAdmin: SuperAdmin | undefined;
  restrictedProjects?: string[];
  keyPermissions?: UserPermissions;
};

/**
 * @param apiKey
 * @param permission
 * @param envs
 * @param project
 * @throws an error if there are no permissions
 */
export function verifyApiKeyPermission({
  apiKey,
  permission,
  organization,
  environments,
  project,
  teams,
  superAdmin,
  restrictedProjects,
  keyPermissions,
}: VerifyApiKeyPermissionOptions) {
  if (apiKey.userId) {
    if (
      !doesUserHavePermission(
        organization,
        permission,
        apiKey,
        teams,
        superAdmin,
        restrictedProjects || [],
        project,
        environments,
      )
    ) {
      throw new Error("API key user does not have this level of access");
    }

    if (apiKey.secret !== true) {
      throw new Error("API key does not have this level of access");
    }
  } else if (apiKey.secret && apiKey.role) {
    const apiKeyPermissions =
      keyPermissions ??
      getRolePermissions(
        apiKey as ApiKeyWithRole,
        organization,
        teams,
        restrictedProjects,
      );

    if (!hasPermission(apiKeyPermissions, permission, project, environments)) {
      throw new Error("API key user does not have this level of access");
    }
  } else {
    // This shouldn't happen (old SDK key with secret === false being used)
    throw new Error("API key does not have this level of access");
  }
}
