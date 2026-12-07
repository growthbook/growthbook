import { NextFunction, Request, Response } from "express";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { needsEmailVerification } from "back-end/src/services/auth/authChecks";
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
