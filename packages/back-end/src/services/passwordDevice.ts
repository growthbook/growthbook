import crypto from "crypto";
import { Request, Response } from "express";
import jwt from "jsonwebtoken";
import { UserInterface } from "shared/types/user";
import { PasswordDeviceCookie } from "back-end/src/util/cookie";
import { JWT_SECRET } from "back-end/src/util/secrets";

const PASSWORD_DEVICE_AUDIENCE = "growthbook-password-device";

// A browser that signed in before gets its own retry counter, so others can't lock it out
export function getPasswordAttemptKey(
  req: Request,
  user: Pick<UserInterface, "id" | "minTokenDate">,
): string {
  try {
    const { sub, jti, iat } = jwt.verify(
      PasswordDeviceCookie.getValue(req),
      JWT_SECRET,
      { algorithms: ["HS256"], audience: PASSWORD_DEVICE_AUDIENCE },
    ) as jwt.JwtPayload;
    // Revoked with the sessions by a password reset or change, like session tokens
    const revoked =
      !!user.minTokenDate &&
      (iat ?? 0) < Math.floor(user.minTokenDate.getTime() / 1000);
    if (sub === user.id && jti && !revoked) return `${user.id}:${jti}`;
  } catch {
    // Missing, expired or forged: use the account-wide counter
  }
  return user.id;
}

export function rememberPasswordDevice(
  req: Request,
  res: Response,
  userId: string,
  deviceId: string = crypto.randomUUID(),
) {
  const token = jwt.sign({}, JWT_SECRET, {
    algorithm: "HS256",
    audience: PASSWORD_DEVICE_AUDIENCE,
    subject: userId,
    jwtid: deviceId,
    expiresIn: "365d",
  });
  PasswordDeviceCookie.setValue(token, req, res);
}
