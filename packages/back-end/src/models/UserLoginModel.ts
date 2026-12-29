import mongoose from "mongoose";
import { logger } from "back-end/src/util/logger";

export interface UserLoginRecord {
  userId: string;
  ip: string;
  userAgent: string;
  dateCreated: Date;
}

const userLoginSchema = new mongoose.Schema({
  userId: String,
  ip: String,
  userAgent: String,
  dateCreated: {
    type: Date,
    // IP addresses are personal data, so logins are only kept for 90 days
    expires: 90 * 24 * 60 * 60,
  },
});
userLoginSchema.index({ userId: 1, dateCreated: -1 });

const UserLoginModel = mongoose.model<UserLoginRecord>(
  "UserLogin",
  userLoginSchema,
);

// Never throws: a failed write must not block the login or its events
export async function recordUserLogin(
  userId: string,
  { ip, userAgent }: Pick<UserLoginRecord, "ip" | "userAgent">,
) {
  await UserLoginModel.create({
    userId,
    ip,
    userAgent,
    dateCreated: new Date(),
  }).catch((e) => logger.error(e, "Failed to record login"));
}

export async function getRecentUserLogins(
  userId: string,
  limit = 25,
): Promise<Pick<UserLoginRecord, "ip" | "userAgent" | "dateCreated">[]> {
  const docs = await UserLoginModel.find({ userId: { $eq: String(userId) } })
    .sort({ dateCreated: -1 })
    .limit(limit);
  return docs.map(({ ip, userAgent, dateCreated }) => ({
    ip,
    userAgent,
    dateCreated,
  }));
}
