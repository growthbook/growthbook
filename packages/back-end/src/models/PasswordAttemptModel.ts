import crypto from "crypto";
import mongoose from "mongoose";
import { isDuplicateKeyError } from "back-end/src/util/mongo.util";
import { getPasswordRetryDelaySeconds } from "back-end/src/util/passwordAttempts";

interface PasswordAttemptInterface {
  key: string;
  failures: number;
  retryAt: Date;
  updatedAt: Date;
}

const passwordAttemptSchema = new mongoose.Schema({
  key: {
    type: String,
    unique: true,
  },
  failures: Number,
  retryAt: Date,
  updatedAt: {
    type: Date,
    // Records clear themselves a day after the last attempt
    expires: 24 * 60 * 60,
  },
});

const PasswordAttemptModel = mongoose.model<PasswordAttemptInterface>(
  "PasswordAttempt",
  passwordAttemptSchema,
);

// `account` is the user id, or the address given when it has no account
function getKey(account: string) {
  return crypto.createHash("sha256").update(account).digest("hex");
}

// Counts a password check for the account before it runs. Returns 0 when the
// check can go ahead, otherwise the seconds to wait before trying again.
export async function startPasswordAttempt(account: string): Promise<number> {
  // Duplicates written before the unique index exists would block its build
  await PasswordAttemptModel.init();
  const key = getKey(account);
  const now = new Date();
  const existing = await PasswordAttemptModel.findOne({ key }).lean();
  const waitMs = existing?.retryAt
    ? existing.retryAt.getTime() - now.getTime()
    : 0;
  if (waitMs > 0) return Math.ceil(waitMs / 1000);

  const failures = (existing?.failures ?? 0) + 1;
  const record = {
    key,
    failures,
    retryAt: new Date(
      now.getTime() + getPasswordRetryDelaySeconds(failures) * 1000,
    ),
    updatedAt: now,
  };

  // Only one of several simultaneous checks for an account goes ahead
  if (existing) {
    const { matchedCount } = await PasswordAttemptModel.updateOne(
      { key, failures: existing.failures },
      { $set: record },
    );
    return matchedCount === 1 ? 0 : 1;
  }
  try {
    await PasswordAttemptModel.create(record);
    return 0;
  } catch (e) {
    if (isDuplicateKeyError(e)) return 1;
    throw e;
  }
}

export async function clearPasswordAttempts(account: string) {
  await PasswordAttemptModel.deleteOne({ key: getKey(account) });
}
