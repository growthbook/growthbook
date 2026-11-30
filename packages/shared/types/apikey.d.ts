import { z } from "zod";
import {
  apiKeySchema,
  secretApiKey,
  secretApiKeyRedacted,
} from "shared/validators";

export type ApiKeyInterface = z.infer<typeof apiKeySchema>;
// For typecasting after verifying that the key has a role
export type ApiKeyWithRole = ApiKeyInterface & { role: string };

export type SecretApiKey = z.infer<typeof secretApiKey>;

export type SecretApiKeyRedacted = z.infer<typeof secretApiKeyRedacted>;

// A PAT that carries its owner's super admin access, for the admin page's
// audit. Never includes the secret.
export type SuperAdminToken = Pick<
  ApiKeyInterface,
  "description" | "organization" | "disabled" | "lastUsed" | "expiresAt"
> & {
  id: string;
  organizationName: string;
  dateCreated: Date;
  // Predates the opt-in: carries the access without having asked for it
  grandfathered: boolean;
  visualEditor: boolean;
  // Whether the viewer may remove its super admin access
  removable: boolean;
  owner: { id: string; name: string; email: string };
};
