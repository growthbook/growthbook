import { z } from "zod";
import { SuperAdminPermission } from "./users";

// The permissions a REST API endpoint checks. A token can't hold the others,
// which only gate the admin page. A new endpoint that checks another
// permission has to add it here before a token can call it.
export const SUPER_ADMIN_TOKEN_PERMISSIONS = [
  "view",
  "create",
  "metadata",
  "impersonate",
] as const satisfies readonly SuperAdminPermission[];

// An API credential for the whole instance, not tied to a user or organization.
export const superAdminTokenValidator = z.strictObject({
  id: z.string(),
  description: z.string(),
  permissions: z.array(z.enum(SUPER_ADMIN_TOKEN_PERMISSIONS)).min(1),
  createdBy: z.string().describe("Email of the super admin who created it"),
  dateCreated: z.date(),
  expiresAt: z.date().nullable().describe("Null means it never expires"),
  lastUsed: z.date().nullable(),
});
export type SuperAdminTokenInterface = z.infer<typeof superAdminTokenValidator>;

export const postSuperAdminTokenBody = z.strictObject({
  description: z.string().trim().min(1),
  permissions: superAdminTokenValidator.shape.permissions,
  expiresAt: z.iso.datetime().nullable(),
});
