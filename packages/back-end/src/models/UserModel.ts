import mongoose from "mongoose";
import uniqid from "uniqid";
import escapeRegExp from "lodash/escapeRegExp";
import { UserInterface } from "shared/types/user";
import {
  usingOpenId,
  validatePasswordFormat,
} from "back-end/src/services/auth";
import { hash } from "back-end/src/services/users";
import {
  ToInterface,
  getCollection,
  removeMongooseFields,
} from "back-end/src/util/mongo.util";
import { IS_CLOUD } from "back-end/src/util/secrets";

const userSchema = new mongoose.Schema({
  id: {
    type: String,
    unique: true,
  },
  name: String,
  email: {
    type: String,
    unique: true,
  },
  passwordHash: String,
  // `true` or an array of SuperAdminPermission
  superAdmin: mongoose.Schema.Types.Mixed,
  verified: Boolean,
  suspended: Boolean,
  authSubject: String,
  agreedToTerms: Boolean,
  npsSurveyStatus: String,
  npsSurveyAt: Date,
  minTokenDate: Date,
  mfaSecret: String,
  mfaEnabled: Boolean,
  mfaLastUsedStep: Number,
  mfaRecoveryCodes: [String],
  mfaAttempts: Number,
  mfaAttemptsResetAt: Date,
  dateCreated: Date,
});

const UserModel = mongoose.model<UserInterface>("User", userSchema);
const COLLECTION = "users";

const toInterface: ToInterface<UserInterface> = (doc) => {
  const obj = removeMongooseFields(doc);
  if (!obj.dateCreated) obj.dateCreated = doc._id?.getTimestamp();
  return obj;
};

export async function markUserAsVerified(id: string) {
  await UserModel.updateOne(
    { id },
    {
      $set: {
        verified: true,
      },
    },
  );
}

export async function setAuthSubject(id: string, authSubject: string) {
  await UserModel.updateOne({ id }, { $set: { authSubject } });
}

export async function getAllUsers(): Promise<UserInterface[]> {
  const users = await getCollection(COLLECTION).find().toArray();
  return users.map((u) => toInterface(u));
}

function getUsersQuery(search?: string, superAdminsOnly?: boolean) {
  const and: object[] = [];
  if (search) {
    and.push({
      $or: [
        { name: { $regex: escapeRegExp(search), $options: "i" } },
        { email: { $regex: escapeRegExp(search), $options: "i" } },
      ],
    });
  }
  if (superAdminsOnly) {
    // Matches junk arrays too, so an audit surfaces anything odd in the field
    and.push({
      $or: [{ superAdmin: true }, { "superAdmin.0": { $exists: true } }],
    });
  }
  return and.length ? { $and: and } : {};
}

export async function getAllUsersFiltered(
  page: number,
  search?: string,
  superAdminsOnly?: boolean,
): Promise<UserInterface[]> {
  const docs = await getCollection(COLLECTION)
    .find(getUsersQuery(search, superAdminsOnly))
    .sort([["dateCreated", -1]])
    .skip((page - 1) * 50)
    .limit(50)
    .toArray();

  return docs.map((u) => redactUserSecrets(toInterface(u)));
}

export function redactUserSecrets(user: UserInterface): UserInterface {
  return {
    ...user,
    passwordHash: "",
    mfaSecret: undefined,
    mfaRecoveryCodes: undefined,
  };
}

export async function getTotalNumUsers(
  search?: string,
  superAdminsOnly?: boolean,
): Promise<number> {
  return await getCollection(COLLECTION).countDocuments(
    getUsersQuery(search, superAdminsOnly),
  );
}

export async function getUserById(id: string): Promise<UserInterface | null> {
  // Global collection: an object here would act as a query operator
  if (id && typeof id !== "string") return null;
  const user = await getCollection(COLLECTION).findOne({ id });
  return user ? toInterface(user) : null;
}

export async function getUserByEmail(
  email: string,
): Promise<UserInterface | null> {
  const collection = getCollection(COLLECTION);
  // $eq + String() so a non-string value can never act as a Mongo operator
  const exactEmail = String(email);

  // Exact case-sensitive match. Existing duplicate accounts (e.g.
  // `User@x.com` and `user@x.com`) keep resolving to their own row.
  const exact = await collection.findOne({ email: { $eq: exactEmail } });
  if (exact) return toInterface(exact);

  // If the input had any uppercase, retry with the lowercased form.
  // `createUser` lowercases on insert, so for any account created
  // after this fix landed this second lookup hits the unique `email`
  // index — no scan.
  const lower = exactEmail.toLowerCase();
  if (lower !== exactEmail) {
    const lowerHit = await collection.findOne({ email: { $eq: lower } });
    if (lowerHit) return toInterface(lowerHit);
  }

  return null;
}

export async function getUsersByIds(ids: string[]): Promise<UserInterface[]> {
  const docs = await getCollection(COLLECTION)
    .find({
      id: { $in: ids },
    })
    .toArray();
  return docs.map((u) => toInterface(u));
}

export async function deleteUser(id: string): Promise<void> {
  await UserModel.deleteOne({ id });
}

export async function createUser({
  name,
  email,
  password,
  verified = false,
  superAdmin = false,
  agreedToTerms = false,
}: {
  name: string;
  email: string;
  password?: string;
  verified?: boolean;
  superAdmin?: boolean;
  agreedToTerms?: boolean;
}) {
  let passwordHash = "";

  if (!usingOpenId()) {
    password = validatePasswordFormat(password);
    passwordHash = await hash(password);
  }

  return toInterface(
    await UserModel.create({
      name,
      email: email.toLowerCase(),
      passwordHash,
      id: uniqid("u_"),
      verified,
      superAdmin,
      dateCreated: new Date(),
      agreedToTerms,
    }),
  );
}

export async function resetMinTokenDate(userId: string) {
  await UserModel.updateOne(
    {
      id: userId,
    },
    {
      $set: {
        minTokenDate: new Date(),
      },
    },
  );
}

export async function updateUser(
  id: string,
  updates: Partial<
    Pick<
      UserInterface,
      "passwordHash" | "name" | "npsSurveyStatus" | "npsSurveyAt"
    >
  >,
) {
  await UserModel.updateOne(
    {
      id,
    },
    {
      $set: updates,
    },
  );
}

export async function startMfaEnrollment(id: string, encryptedSecret: string) {
  await UserModel.updateOne(
    { id, mfaEnabled: { $ne: true } },
    {
      $set: { mfaSecret: encryptedSecret, mfaEnabled: false },
      $unset: { mfaLastUsedStep: 1, mfaRecoveryCodes: 1 },
    },
  );
}

// Only enables the secret that was verified, in case setup restarted meanwhile
export async function enableMfa(
  id: string,
  verifiedSecret: string,
  recoveryCodeHashes: string[],
): Promise<boolean> {
  const res = await UserModel.updateOne(
    { id, mfaEnabled: false, mfaSecret: verifiedSecret },
    { $set: { mfaEnabled: true, mfaRecoveryCodes: recoveryCodeHashes } },
  );
  return res.modifiedCount === 1;
}

export async function setMfaRecoveryCodes(
  id: string,
  recoveryCodeHashes: string[],
) {
  await UserModel.updateOne(
    { id, mfaEnabled: true },
    { $set: { mfaRecoveryCodes: recoveryCodeHashes } },
  );
}

// Atomic, so a recovery code works exactly once
export async function consumeMfaRecoveryCode(
  id: string,
  hash: string,
): Promise<boolean> {
  const res = await UserModel.updateOne(
    { id, mfaEnabled: true, mfaRecoveryCodes: hash },
    { $pull: { mfaRecoveryCodes: hash } },
  );
  return res.modifiedCount === 1;
}

export async function disableMfa(id: string) {
  await UserModel.updateOne(
    { id },
    {
      $unset: {
        mfaSecret: 1,
        mfaEnabled: 1,
        mfaLastUsedStep: 1,
        mfaRecoveryCodes: 1,
      },
    },
  );
}

// Conditional on the old step so two concurrent logins can't both spend one code
export async function claimMfaStep(
  id: string,
  previousStep: number | undefined,
  step: number,
): Promise<boolean> {
  const res = await UserModel.updateOne(
    { id, mfaLastUsedStep: previousStep ?? { $exists: false } },
    { $set: { mfaLastUsedStep: step } },
  );
  return res.modifiedCount === 1;
}

export async function reserveMfaAttempt(
  id: string,
  max: number,
  windowMs: number,
): Promise<boolean> {
  const now = new Date();
  await UserModel.updateOne(
    {
      id,
      $or: [
        { mfaAttemptsResetAt: { $exists: false } },
        { mfaAttemptsResetAt: { $lte: now } },
      ],
    },
    {
      $set: {
        mfaAttempts: 0,
        mfaAttemptsResetAt: new Date(now.getTime() + windowMs),
      },
    },
  );
  const res = await UserModel.updateOne(
    { id, mfaAttempts: { $lt: max } },
    { $inc: { mfaAttempts: 1 } },
  );
  return res.modifiedCount === 1;
}

export async function releaseMfaAttempt(id: string) {
  await UserModel.updateOne(
    { id, mfaAttempts: { $gt: 0 } },
    { $inc: { mfaAttempts: -1 } },
  );
}

export async function hasUser() {
  const doc = await getCollection(COLLECTION).findOne();
  return !!doc;
}

export async function getUserIdsAndEmailsForAllUsersInDb() {
  if (IS_CLOUD) {
    throw new Error(
      "getUserIdsAndEmailsForAllUsersInDb() is not supported on cloud",
    );
  }

  const users = await getCollection(COLLECTION)
    .find({}, { projection: { email: 1, id: 1 } })
    .toArray();

  return users.map((u) => ({
    id: u.id,
    email: u.email,
  }));
}

export async function getEmailFromUserId(userId: string) {
  if (userId && typeof userId !== "string") return "";
  const u = await getCollection(COLLECTION).findOne({ id: userId });
  return u?.email || "";
}
