import { Request, Response } from "express";
import { z } from "zod";
import { UserInterface } from "shared/types/user";
import {
  createForgotPasswordToken,
  deleteForgotPasswordToken,
  getUserIdFromForgotPasswordToken,
} from "back-end/src/models/ForgotPasswordModel";
import {
  createOrganization,
  findOrganizationById,
  hasOrganization,
} from "back-end/src/models/OrganizationModel";
import {
  clearPasswordAttempts,
  startPasswordAttempt,
} from "back-end/src/models/PasswordAttemptModel";
import { IS_CLOUD, IS_LOCALHOST } from "back-end/src/util/secrets";
import {
  getPasswordAttemptKey,
  rememberPasswordDevice,
} from "back-end/src/services/passwordDevice";
import { formatRetryWait } from "back-end/src/util/passwordAttempts";
import { isEmailEnabled } from "back-end/src/services/email";
import {
  deleteAuthCookies,
  getAuthConnection,
  isNewInstallation,
  validatePasswordFormat,
} from "back-end/src/services/auth";
import {
  IdTokenCookie,
  RefreshTokenCookie,
  SSOConnectionIdCookie,
  isIdTokenExpired,
  isIdTokenUnverified,
  setIdTokenCookie,
} from "back-end/src/util/cookie";
import {
  getContextForAgendaJobByOrgObject,
  getContextFromReq,
} from "back-end/src/services/organizations";
import { updatePassword, verifyPassword } from "back-end/src/services/users";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { _dangerousGetSSOConnectionsByEmailDomain } from "back-end/src/models/SSOConnectionModel";
import { logger } from "back-end/src/util/logger";
import {
  resetMinTokenDate,
  getEmailFromUserId,
  createUser,
  getUserByEmail,
  getUserById,
  requestVerifyEmailRecheck,
} from "back-end/src/models/UserModel";
import { AuthRefreshModel } from "back-end/src/models/AuthRefreshModel";
import { RetriableAuthError } from "back-end/src/services/auth/authChecks";
import { reissueAttributionCookie } from "back-end/src/util/signup-attribution";

export async function getHasOrganizations(req: Request, res: Response) {
  const hasOrg = IS_CLOUD && !IS_LOCALHOST ? true : await hasOrganization();
  return res.json({
    status: 200,
    hasOrganizations: hasOrg,
  });
}

const auth = getAuthConnection();

function getSsoConnectionIdForResponse(req: Request) {
  return SSOConnectionIdCookie.getValue(req) || undefined;
}

// The verification email's link lands here, possibly on a device with no
// session, so the caller is unknown and the email is only a hint.
export async function postEmailVerified(req: Request, res: Response) {
  const email = z.string().email().safeParse(req.body?.email);
  if (IS_CLOUD && email.success) {
    await requestVerifyEmailRecheck(email.data);
  }
  // Same answer either way, so this can't be used to look up accounts
  return res.json({ status: 200 });
}

export async function postRefresh(req: Request, res: Response) {
  // First try getting the idToken from cookies. If the cookie has outlived
  // the JWT (e.g. provider access_token TTL > id_token TTL), drop it and
  // fall through to the refresh-token flow so the session self-heals.
  const idToken = IdTokenCookie.getValue(req);
  // A token issued before the user verified their email still says unverified,
  // so the app can ask for a new one. Verified tokens are never re-fetched.
  const force = !!req.query.force && isIdTokenUnverified(idToken);
  if (force) {
    // A forced refresh must stay on the session's own connection, so a crafted
    // link can't send the refresh token to another one
    delete req.query.ssoId;
    delete req.headers["x-sso-connection-id"];
  }
  if (idToken && !isIdTokenExpired(idToken) && !force) {
    return res.json({
      status: 200,
      token: idToken,
      ssoConnectionId: getSsoConnectionIdForResponse(req),
    });
  }
  if (idToken && !force) {
    IdTokenCookie.setValue("", req, res);
  }

  // Then, try using a refreshToken
  try {
    const refreshToken = RefreshTokenCookie.getValue(req);
    if (!refreshToken) {
      throw new Error("Missing refresh token");
    }
    const { idToken, refreshToken: newRefreshToken } = await auth.refresh(
      req,
      res,
      refreshToken,
    );

    // Defend against a freshly-issued token that's already expired (severe
    // clock skew, misbehaving provider). Returning it would make the client
    // 401 on every call until the next /auth/refresh; bail to the
    // unauthenticated path instead.
    if (isIdTokenExpired(idToken)) {
      throw new Error("Refreshed idToken is already expired");
    }

    setIdTokenCookie(idToken, req, res);
    if (newRefreshToken) {
      RefreshTokenCookie.setValue(newRefreshToken, req, res);
    }

    return res.json({
      status: 200,
      token: idToken,
      ssoConnectionId: getSsoConnectionIdForResponse(req),
    });
  } catch (e) {
    // A failed forced refresh keeps the session it already had
    if (force && !isIdTokenExpired(idToken)) {
      return res.json({
        status: 200,
        token: idToken,
        ssoConnectionId: getSsoConnectionIdForResponse(req),
      });
    }
    // Could not refresh
    const data = await auth.getUnauthenticatedResponse(req, res);
    return res.json({
      status: 200,
      ...data,
    });
  }
}

export async function postOAuthCallback(req: Request, res: Response) {
  try {
    const { idToken, refreshToken } = await auth.processCallback(
      req,
      res,
      null,
    );

    if (!idToken) {
      throw new Error("Could not authenticate");
    }

    RefreshTokenCookie.setValue(refreshToken, req, res);
    setIdTokenCookie(idToken, req, res);

    // Harden gb_attr against Safari ITP's 7-day JS-cookie cap by re-issuing
    // it server-side. Cloud-only since the cookie domain (.growthbook.io)
    // and the downstream attribution forwarding are both Cloud concerns.
    if (IS_CLOUD) {
      reissueAttributionCookie(req, res);
    }

    return res.status(200).json({
      status: 200,
    });
  } catch (e) {
    req.log.error(e, "Error signing in");
    return res.status(400).json({
      status: 400,
      message: "Error Signing In",
      // The front-end silently restarts the login for failures a fresh flow fixes
      ...(e instanceof RetriableAuthError && { code: "stale_login_attempt" }),
    });
  }
}

export async function setResponseCookies(
  req: Request,
  res: Response,
  user: UserInterface,
) {
  const { idToken, refreshToken } = await auth.processCallback(req, res, user);

  if (!idToken) {
    return res.status(400).json({
      status: 400,
      message: "Unable to create id token for user",
    });
  }

  setIdTokenCookie(idToken, req, res);
  RefreshTokenCookie.setValue(refreshToken, req, res);

  return idToken;
}

export async function sendLocalSuccessResponse(
  req: Request,
  res: Response,
  user: UserInterface,
  projectId?: string,
) {
  const idToken = await setResponseCookies(req, res, user);

  res.status(200).json({
    status: 200,
    token: idToken,
    projectId,
  });
}

export async function postLogout(req: Request, res: Response) {
  let redirectURI = "";
  try {
    redirectURI = await auth.logout(req, res);
  } catch (e) {
    req.log.error(e, "Failed to logout of SSO");
  }
  deleteAuthCookies(req, res);

  return res.status(200).json({
    status: 200,
    redirectURI,
  });
}

export async function postLogin(
  // eslint-disable-next-line
  req: Request<any, any, { email: unknown; password: unknown }>,
  res: Response,
) {
  const { email, password } = req.body;

  if (typeof email !== "string" || typeof password !== "string") {
    throw new Error("Invalid email or password");
  }

  validatePasswordFormat(password);

  const user = await getUserByEmail(email);
  const attemptKey = user
    ? getPasswordAttemptKey(req, user)
    : email.toLowerCase();
  const waitSeconds = await startPasswordAttempt(attemptKey);
  if (waitSeconds > 0) return sendTooManyAttempts(res, waitSeconds);

  const valid = await verifyPassword(user, password);
  if (!user || !valid) {
    req.log.info((user ? "Invalid password for: " : "Unknown email: ") + email);
    return res.status(400).json({
      status: 400,
      message: "Invalid email or password",
    });
  }

  await finishPasswordAttempt(req, res, user.id, attemptKey);
  sendLocalSuccessResponse(req, res, user);
}

async function finishPasswordAttempt(
  req: Request,
  res: Response,
  userId: string,
  attemptKey: string,
) {
  await clearPasswordAttempts(userId);
  if (attemptKey !== userId) {
    await clearPasswordAttempts(attemptKey);
  } else {
    rememberPasswordDevice(req, res, userId);
  }
}

function sendTooManyAttempts(res: Response, waitSeconds: number) {
  res.set("Retry-After", String(waitSeconds));
  return res.status(429).json({
    status: 429,
    message: `Too many failed attempts. Try again in ${formatRetryWait(waitSeconds)}, or reset your password.`,
  });
}

export async function postRegister(
  // eslint-disable-next-line
  req: Request<any, any, { email: unknown; name: unknown; password: unknown }>,
  res: Response,
) {
  const { email, name, password } = req.body;

  if (
    typeof email !== "string" ||
    typeof name !== "string" ||
    typeof password !== "string"
  ) {
    throw new Error("Invalid arguments");
  }

  validatePasswordFormat(password);

  // TODO: validate email and name

  const existingUser = await getUserByEmail(email);
  if (existingUser) {
    // Try to login to existing account
    const attemptKey = getPasswordAttemptKey(req, existingUser);
    const waitSeconds = await startPasswordAttempt(attemptKey);
    if (waitSeconds > 0) return sendTooManyAttempts(res, waitSeconds);

    const valid = await verifyPassword(existingUser, password);
    if (!valid) {
      return res.status(400).json({
        status: 400,
        message: "That email address is already registered.",
      });
    }

    await finishPasswordAttempt(req, res, existingUser.id, attemptKey);
    return sendLocalSuccessResponse(req, res, existingUser);
  }

  // Create new account
  const user = await createUser({ name, email, password });
  rememberPasswordDevice(req, res, user.id);
  sendLocalSuccessResponse(req, res, user);
}

export async function postFirstTimeRegister(
  req: Request<
    // eslint-disable-next-line
    any,
    // eslint-disable-next-line
    any,
    {
      email: unknown;
      name: unknown;
      password: unknown;
      companyname: unknown;
    }
  >,
  res: Response,
) {
  // Only allow this API endpoint when it's a brand-new installation with no users yet
  const newInstallation = await isNewInstallation();
  if (!newInstallation) {
    throw new Error(
      "An organization is already configured. Please refresh the page and try again.",
    );
  }

  const { email, name, password, companyname } = req.body;

  if (
    typeof email !== "string" ||
    typeof name !== "string" ||
    typeof password !== "string" ||
    typeof companyname !== "string"
  ) {
    throw new Error("Invalid arguments");
  }

  validatePasswordFormat(password);
  if (companyname.length < 3) {
    throw Error("Company length must be at least 3 characters");
  }

  const existingUser = await getUserByEmail(email);
  if (existingUser) {
    return res.status(400).json({
      status: 400,
      message: "An error occurred, please refresh the page and try again.",
    });
  }

  // grant the first user on a new installation super admin access
  const user = await createUser({ name, email, password, superAdmin: true });

  const org = await createOrganization({
    email,
    userId: user.id,
    name: companyname,
  });

  const context = getContextForAgendaJobByOrgObject(org);

  const project = await context.models.projects.create({
    name: "My First Project",
  });

  rememberPasswordDevice(req, res, user.id);
  sendLocalSuccessResponse(req, res, user, project.id);
}

export async function postForgotPassword(
  // eslint-disable-next-line
  req: Request<any, any, { email: unknown }>,
  res: Response,
) {
  const { email } = req.body;
  if (!email || typeof email !== "string") {
    throw new Error("Invalid email");
  }

  // Same reply for every address: the link is created and sent after replying
  createForgotPasswordToken(email).catch((e) =>
    logger.error(e, "Failed to send password reset link"),
  );

  if (!isEmailEnabled()) {
    throw new Error(
      "Email server not configured. Check server logs for reset link.",
    );
  }

  res.status(200).json({
    status: 200,
  });
}

export async function getResetPassword(
  req: Request<{ token: unknown }>,
  res: Response,
) {
  const { token } = req.params;
  if (!token || typeof token !== "string") {
    throw new Error("Invalid password reset token.");
  }

  const userId = await getUserIdFromForgotPasswordToken(token);

  if (!userId) {
    throw new Error("Invalid password reset token.");
  }

  const email = await getEmailFromUserId(userId);
  if (!email) {
    throw new Error("Could not find user for that password reset token.");
  }

  res.status(200).json({
    status: 200,
    email,
  });
}

export async function getSSOConnectionFromDomain(
  // eslint-disable-next-line
  req: Request<any, any, { domain: unknown }>,
  res: Response,
) {
  const { domain } = req.body;
  if (!domain || typeof domain !== "string") {
    throw new Error("Invalid domain");
  }

  const connections = await _dangerousGetSSOConnectionsByEmailDomain(domain);

  // Connections whose organization has been disabled cannot be used to log in
  const active: typeof connections = [];
  for (const connection of connections) {
    if (connection.organization) {
      const org = await findOrganizationById(connection.organization);
      if (org?.disabled) continue;
    }
    active.push(connection);
  }

  if (active.length > 1) {
    // Ambiguous - we can't know which org the user intends to log in to
    logger.error(
      { domain, connectionIds: active.map((c) => c.id) },
      "Multiple active SSO connections match email domain",
    );
    throw new Error(
      `Multiple SSO Connections exist for *@${domain}. Please contact support.`,
    );
  }

  const sso = active[0];

  if (!sso?.id) {
    throw new Error(`Unknown SSO Connection for *@${domain}`);
  }

  SSOConnectionIdCookie.setValue(sso.id, req, res);

  return res.status(200).json({
    status: 200,
  });
}

export async function postResetPassword(
  // eslint-disable-next-line
  req: Request<{ token: unknown }, any, { password: unknown }>,
  res: Response,
) {
  const { token } = req.params;
  const { password } = req.body;

  if (!token || typeof token !== "string") {
    throw new Error("Invalid password reset token.");
  }
  if (!password || typeof password !== "string") {
    throw new Error("Invalid password");
  }

  const userId = await getUserIdFromForgotPasswordToken(token);

  if (!userId) {
    throw new Error("Invalid password reset token.");
  }

  const email = await getEmailFromUserId(userId);
  if (!email) {
    throw new Error("Could not find user for that password reset token.");
  }

  await updatePassword(userId, password);
  await deleteForgotPasswordToken(token);
  await clearPasswordAttempts(userId);

  // Revoke all refresh tokens for the user
  // Revoke all active JWT sessions for the user
  await resetMinTokenDate(userId);
  await AuthRefreshModel.deleteMany({
    userId: userId,
  });
  rememberPasswordDevice(req as Request, res, userId);

  res.status(200).json({
    status: 200,
    email,
  });
}

export async function postChangePassword(
  req: AuthRequest<{
    currentPassword: string;
    newPassword: string;
  }>,
  res: Response,
) {
  const { currentPassword, newPassword } = req.body;
  const { userId } = getContextFromReq(req);

  const user = await getUserById(userId);
  if (!user) {
    throw new Error("Invalid user");
  }
  validatePasswordFormat(newPassword);

  const attemptKey = getPasswordAttemptKey(req as Request, user);
  const waitSeconds = await startPasswordAttempt(attemptKey);
  if (waitSeconds > 0) return sendTooManyAttempts(res, waitSeconds);

  const valid = await verifyPassword(user, currentPassword);
  if (!valid) {
    throw new Error("Current password is incorrect");
  }

  await clearPasswordAttempts(user.id);
  await updatePassword(user.id, newPassword);

  // Revoke all refresh tokens for the user
  // Revoke all active JWT sessions for the user
  await resetMinTokenDate(userId);
  await AuthRefreshModel.deleteMany({
    userId: userId,
  });
  // The change revoked every device token, this browser's included
  rememberPasswordDevice(req as Request, res, user.id);

  // Send back an updated token for the current user so they are not logged out
  sendLocalSuccessResponse(req as Request, res, user);
}
