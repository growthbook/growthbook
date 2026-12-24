import { NextFunction, Request, Response } from "express";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import {
  isGatedApiCreate,
  needsEmailVerification,
} from "back-end/src/services/auth/authChecks";
import { _dangerousGetSSOConnectionsByOrganization } from "back-end/src/models/SSOConnectionModel";
import { ApiRequestLocals } from "back-end/types/api";
import { IS_CLOUD } from "back-end/src/util/secrets";

export function isEmailVerificationRequired(req: AuthRequest): boolean {
  return needsEmailVerification({
    isCloud: IS_CLOUD,
    authSubject: req.authSubject,
    ssoConnectionId: req.loginMethod?.id,
    verified: req.verified,
  });
}

// Guards the actions most open to abuse from throwaway accounts
export function requireVerifiedEmail(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (isEmailVerificationRequired(req as AuthRequest)) {
    res.status(403).json({
      status: 403,
      message: "Verify your email address to continue.",
    });
    return;
  }
  next();
}

// For routes where only some requests are worth guarding
export function requireVerifiedEmailIf(when: (req: Request) => boolean) {
  return (req: Request, res: Response, next: NextFunction) =>
    when(req) ? requireVerifiedEmail(req, res, next) : next();
}

// The REST API takes session tokens and OAuth tokens, so the same creates are
// guarded there. A token other than a session carries no login details, so it
// goes by the stored user. Members of an organization with Enterprise SSO are
// let through, since their identity provider may never mark an email verified.
export function requireVerifiedEmailForApi(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (!IS_CLOUD || !isGatedApiCreate(req.method, req.path)) return next();
  const apiReq = req as Request & ApiRequestLocals;
  if (apiReq.isJwtAuth) return requireVerifiedEmail(req, res, next);
  if (!apiReq.user || apiReq.user.verified) return next();

  const org = apiReq.organization;
  if (org.restrictLoginMethod) return next();
  _dangerousGetSSOConnectionsByOrganization(org.id)
    .then((connections) => {
      if (connections.length) return next();
      res.status(403).json({
        message: "Verify your email address to continue.",
      });
    })
    .catch(next);
}
