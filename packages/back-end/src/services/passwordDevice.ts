import crypto from "crypto";
import { Request, Response } from "express";
import jwt from "jsonwebtoken";
import { PasswordDeviceCookie } from "back-end/src/util/cookie";
import { JWT_SECRET } from "back-end/src/util/secrets";

const PASSWORD_DEVICE_AUDIENCE = "growthbook-password-device";

// A browser that signed in before gets its own retry counter, so others can't lock it out
export function getPasswordAttemptKey(req: Request, userId: string): string {
  try {
    const { sub, jti } = jwt.verify(
      PasswordDeviceCookie.getValue(req),
      JWT_SECRET,
      { algorithms: ["HS256"], audience: PASSWORD_DEVICE_AUDIENCE },
    ) as jwt.JwtPayload;
    if (sub === userId && jti) return `${userId}:${jti}`;
  } catch {
    // Missing, expired or forged: use the account-wide counter
  }
  return userId;
}

export function rememberPasswordDevice(
  req: Request,
  res: Response,
  userId: string,
) {
  const token = jwt.sign({}, JWT_SECRET, {
    algorithm: "HS256",
    audience: PASSWORD_DEVICE_AUDIENCE,
    subject: userId,
    jwtid: crypto.randomUUID(),
    expiresIn: "365d",
  });
  PasswordDeviceCookie.setValue(token, req, res);
}
