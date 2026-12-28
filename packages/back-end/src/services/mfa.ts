import crypto from "crypto";
import { Request, Response } from "express";
import { AES, enc } from "crypto-js";
import { UserInterface } from "shared/types/user";
import { ENCRYPTION_KEY } from "back-end/src/util/secrets";
import {
  claimMfaStep,
  consumeMfaRecoveryCode,
  releaseMfaAttempt,
  reserveMfaAttempt,
  resetMinTokenDate,
} from "back-end/src/models/UserModel";
import { AuthRefreshModel } from "back-end/src/models/AuthRefreshModel";
import { RefreshTokenCookie, setIdTokenCookie } from "back-end/src/util/cookie";
import { getAuthConnection } from "back-end/src/services/auth";
import { base32Encode, verifyTotp } from "back-end/src/util/totp";
import { TooManyRequestsError } from "back-end/src/util/errors";

export function encryptMfaSecret(secret: Buffer): string {
  return AES.encrypt(secret.toString("hex"), ENCRYPTION_KEY).toString();
}

// A wrong key can decrypt to garbage instead of throwing, so check for hex
function decryptMfaSecretHex(ciphertext: string, key: string): string | null {
  try {
    const hex = AES.decrypt(ciphertext, key).toString(enc.Utf8);
    return /^(?:[0-9a-f]{2})+$/.test(hex) ? hex : null;
  } catch {
    return null;
  }
}

function decryptMfaSecret(ciphertext: string): Buffer {
  return Buffer.from(
    decryptMfaSecretHex(ciphertext, ENCRYPTION_KEY) ?? "",
    "hex",
  );
}

export function reencryptMfaSecret(ciphertext: string, oldKey: string): string {
  if (decryptMfaSecretHex(ciphertext, ENCRYPTION_KEY)) return ciphertext;
  const hex = decryptMfaSecretHex(ciphertext, oldKey);
  if (!hex) {
    throw new Error("Could not decrypt the MFA secret with either key");
  }
  return AES.encrypt(hex, ENCRYPTION_KEY).toString();
}

function hashRecoveryCode(code: string): string {
  const normalized = code.replace(/[\s-]/g, "").toUpperCase();
  return crypto.createHash("sha256").update(normalized).digest("hex");
}

// 80 random bits each, so a plain SHA-256 is enough to store them
export function generateRecoveryCodes(): { codes: string[]; hashes: string[] } {
  const codes = Array.from({ length: 10 }, () =>
    base32Encode(crypto.randomBytes(10))
      .toLowerCase()
      .match(/.{4}/g)!
      .join("-"),
  );
  return { codes, hashes: codes.map(hashRecoveryCode) };
}

async function verifyUserMfaCode(
  user: Pick<UserInterface, "id" | "mfaSecret" | "mfaLastUsedStep">,
  code: unknown,
): Promise<boolean> {
  if (!user.mfaSecret || typeof code !== "string") return false;
  // Apps display codes as "123 456"
  const trimmed = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(trimmed)) {
    return consumeMfaRecoveryCode(user.id, hashRecoveryCode(trimmed));
  }
  const key = decryptMfaSecret(user.mfaSecret);
  if (!key.length) return false;
  const step = verifyTotp(key, trimmed, user.mfaLastUsedStep);
  if (step === null) return false;
  return claimMfaStep(user.id, user.mfaLastUsedStep, step);
}

const MFA_WINDOW_MS = 15 * 60 * 1000;
const MFA_MAX_FAILURES = 10;
export async function assertMfaCode(
  user: Pick<UserInterface, "id" | "mfaSecret" | "mfaLastUsedStep">,
  code: unknown,
) {
  // Keyed by user, so only someone past the password check can spend attempts
  if (!(await reserveMfaAttempt(user.id, MFA_MAX_FAILURES, MFA_WINDOW_MS))) {
    throw new TooManyRequestsError(
      "Too many authentication code attempts. Try again later.",
    );
  }
  let valid: boolean;
  try {
    valid = await verifyUserMfaCode(user, code);
  } catch (e) {
    await releaseMfaAttempt(user.id);
    throw e;
  }
  if (!valid) throw new Error("Invalid authentication code");
  await releaseMfaAttempt(user.id);
}

export async function replaceLocalSessions(
  req: Request,
  res: Response,
  user: UserInterface,
  mfa: boolean,
) {
  // Also kills other sessions' unexpired JWTs; this one's new token shares the second
  await resetMinTokenDate(user.id);
  await AuthRefreshModel.deleteMany({ userId: user.id });
  const { idToken, refreshToken } = await getAuthConnection().processCallback(
    req,
    res,
    user,
    mfa,
  );
  setIdTokenCookie(idToken, req, res);
  RefreshTokenCookie.setValue(refreshToken, req, res);
  return idToken;
}
