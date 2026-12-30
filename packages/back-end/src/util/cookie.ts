import { z } from "zod";
import { Request, Response } from "express";
import jwt from "jsonwebtoken";

class Cookie {
  private key: string;
  private expires: number;
  private path?: string;
  constructor(key: string, expires: number, path?: string) {
    this.key = key;
    this.expires = expires;
    this.path = path;
  }

  setValue(value: string, req: Request, res: Response, maxAge: number = 0) {
    const opts: {
      httpOnly: boolean;
      maxAge: number;
      secure: boolean;
      path?: string;
    } = {
      httpOnly: true,
      maxAge: maxAge || this.expires,
      secure: req.secure,
    };
    if (this.path) {
      opts.path = this.path;
    }

    if (!value) {
      res.clearCookie(this.key, opts);
    } else {
      res.cookie(this.key, value, opts);
    }

    // Clear any legacy cookie at the default path during transition
    if (this.path) {
      res.clearCookie(this.key, {
        httpOnly: true,
        secure: req.secure,
      });
    }

    req.cookies[this.key] = value;
  }

  // cookie-parser JSON-decodes any cookie whose value starts with `j:`, so
  // req.cookies can hold arbitrary attacker-controlled objects. Never hand one
  // to a caller — an object reaching a Mongo filter turns into an operator
  // injection (e.g. `j:{"$ne":""}` matching any refresh token).
  getValue(req: Request): string {
    const value = req.cookies[this.key];
    return typeof value === "string" ? value : "";
  }
}

function days(n: number) {
  return n * 24 * 60 * 60 * 1000;
}
function minutes(n: number) {
  return n * 60 * 1000;
}
export const SSOConnectionIdCookie = new Cookie("SSO_CONNECTION_ID", days(30));
export const RefreshTokenCookie = new Cookie(
  "AUTH_REFRESH_TOKEN",
  days(30),
  "/auth",
);
export const IdTokenCookie = new Cookie("AUTH_ID_TOKEN", minutes(15));

// Per-browser key that OAuth state/PKCE values derive from, so no per-flow storage is needed
export const AuthSecretCookie = new Cookie("AUTH_SECRET", days(365));
// Kept through logout: browsers that signed in with a password get their own retry counter
export const PasswordDeviceCookie = new Cookie(
  "AUTH_PASSWORD_DEVICE",
  days(365),
  "/auth",
);
// Hint that this browser was recently sent to an enterprise IdP, for the confirm prompt
export const PendingSSOConnectionCookie = new Cookie(
  "AUTH_PENDING_SSO",
  minutes(10),
);

// Read the JWT's `exp` claim without verifying the signature — we only trust
// the cookie value once a downstream middleware has verified it.
function getJwtExpMs(idToken: string): number | null {
  if (!idToken) return null;
  try {
    const decoded = jwt.decode(idToken) as { exp?: number } | null;
    if (decoded?.exp) return decoded.exp * 1000;
  } catch (_) {
    // fall through
  }
  return null;
}

export function isIdTokenUnverified(idToken: string): boolean {
  try {
    const decoded = z
      .object({ email_verified: z.boolean() })
      .safeParse(jwt.decode(idToken));
    return decoded.success && !decoded.data.email_verified;
  } catch {
    return false;
  }
}

// Set the AUTH_ID_TOKEN cookie that expires based on the JWT's `exp` claim
export function setIdTokenCookie(idToken: string, req: Request, res: Response) {
  const expMs = getJwtExpMs(idToken);
  // If the token is already expired, don't store it, clear instead.
  if (expMs !== null && expMs <= Date.now()) {
    IdTokenCookie.setValue("", req, res);
    return;
  }
  // Fall back to 15 minutes if the `exp` claim is not present.
  const maxAge = expMs ? expMs - Date.now() : minutes(15);
  IdTokenCookie.setValue(idToken, req, res, maxAge);
}

export function isIdTokenExpired(idToken: string): boolean {
  const expMs = getJwtExpMs(idToken);
  if (expMs === null) return false;
  return expMs <= Date.now();
}
