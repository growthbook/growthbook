import crypto from "crypto";
import mongoose from "mongoose";
import uniqid from "uniqid";
import { SuperAdminTokenInterface } from "shared/validators";
import { hashToken } from "back-end/src/util/oauth-token.util";

// Lets the API middleware tell these apart from API keys without a lookup.
export const SUPER_ADMIN_TOKEN_PREFIX = "gbsa_";

type SuperAdminTokenDoc = SuperAdminTokenInterface & { keyHash: string };

const superAdminTokenSchema = new mongoose.Schema({
  id: { type: String, unique: true },
  // Only the hash is stored, so the token can't be revealed after creation.
  keyHash: { type: String, unique: true },
  description: String,
  permissions: [String],
  createdBy: String,
  dateCreated: Date,
  expiresAt: Date,
  lastUsed: Date,
});

const SuperAdminTokenModel = mongoose.model<SuperAdminTokenDoc>(
  "SuperAdminToken",
  superAdminTokenSchema,
);

function toInterface(doc: SuperAdminTokenDoc): SuperAdminTokenInterface {
  return {
    id: doc.id,
    description: doc.description,
    permissions: doc.permissions,
    createdBy: doc.createdBy,
    dateCreated: doc.dateCreated,
    expiresAt: doc.expiresAt ?? null,
    lastUsed: doc.lastUsed ?? null,
  };
}

export async function _dangerousCreateSuperAdminToken(
  data: Pick<
    SuperAdminTokenInterface,
    "description" | "permissions" | "createdBy" | "expiresAt"
  >,
): Promise<{ token: SuperAdminTokenInterface; key: string }> {
  const key =
    SUPER_ADMIN_TOKEN_PREFIX + crypto.randomBytes(32).toString("base64url");
  const doc = await SuperAdminTokenModel.create({
    ...data,
    id: uniqid("sat_"),
    keyHash: hashToken(key),
    dateCreated: new Date(),
    lastUsed: null,
  });
  return { token: toInterface(doc.toJSON()), key };
}

export async function _dangerousGetAllSuperAdminTokens(): Promise<
  SuperAdminTokenInterface[]
> {
  const docs = await SuperAdminTokenModel.find().sort({ dateCreated: -1 });
  return docs.map((d) => toInterface(d.toJSON()));
}

export async function _dangerousGetSuperAdminTokenById(
  id: string,
): Promise<SuperAdminTokenInterface | null> {
  const doc = await SuperAdminTokenModel.findOne({ id: { $eq: String(id) } });
  return doc ? toInterface(doc.toJSON()) : null;
}

export async function _dangerousDeleteSuperAdminToken(id: string) {
  await SuperAdminTokenModel.deleteOne({ id: { $eq: String(id) } });
}

// Looks a token up by its secret and records the attempt, so an expired
// token's `lastUsed` shows whether something still depends on it.
export async function _dangerousUseSuperAdminToken(
  key: string,
): Promise<SuperAdminTokenInterface> {
  const doc = await SuperAdminTokenModel.findOneAndUpdate(
    { keyHash: hashToken(key) },
    { $set: { lastUsed: new Date() } },
  );
  if (!doc) throw new Error("Invalid API key");
  if (doc.expiresAt && doc.expiresAt < new Date()) {
    throw new Error(
      "This super admin token has expired. A super admin can create a new one on the admin page.",
    );
  }
  return toInterface(doc.toJSON());
}
