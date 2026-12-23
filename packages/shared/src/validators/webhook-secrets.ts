import { z } from "zod";
import { CreateProps, UpdateProps } from "shared/types/base-model";
import { apiBaseSchema } from "./base-model";
import { namedSchema } from "./openapi-helpers";

export const webhookSecretSchema = z
  .object({
    id: z.string(),
    organization: z.string(),
    dateCreated: z.date(),
    dateUpdated: z.date(),
    key: z.string(),
    value: z.string(),
    allowedOrigins: z.array(z.string()).optional(),
    description: z.string().optional(),
  })
  .strict();
export type WebhookSecretInterface = z.infer<typeof webhookSecretSchema>;

export type WebhookSecretFrontEndInterface = Omit<
  WebhookSecretInterface,
  "value"
>;

// `value` is write-only: never returned by the API.
export const apiWebhookSecretValidator = namedSchema(
  "WebhookSecret",
  apiBaseSchema.safeExtend({
    key: z.string(),
    description: z.string().optional(),
    allowedOrigins: z
      .array(z.string())
      .optional()
      .describe("Origins the secret may be sent to. Empty allows any."),
  }),
);

export const apiCreateWebhookSecretBody = z.strictObject({
  key: z
    .string()
    .describe("Reference it in a webhook URL or header as `{{ KEY }}`"),
  value: z.string(),
  description: z.string().optional(),
  allowedOrigins: z.array(z.string()).optional(),
});
export const apiUpdateWebhookSecretBody = apiCreateWebhookSecretBody.partial();

export type CreateWebhookSecretProps = CreateProps<WebhookSecretInterface>;
export type UpdateWebhookSecretProps = UpdateProps<WebhookSecretInterface>;

// A secret with allowed origins may only be sent to those.
export const webhookSecretAllowsOrigin = (
  secret: { allowedOrigins?: string[] },
  origin: string,
): boolean =>
  !secret.allowedOrigins?.length || secret.allowedOrigins.includes(origin);

// A secret reference in a webhook's endpoint or headers: `{{ KEY }}`, with
// optional square brackets as in `{{[key with spaces]}}`. This is the whole
// template language: plain substitution, nothing a URL's author can program.
// Groups 1 and 3 capture the extra braces of a `{{{ KEY }}}`.
// One class between the braces, so an unclosed `{{` can't backtrack.
export const WEBHOOK_SECRET_REFERENCE = /(\{?)\{\{([^{}]+)\}\}(\}?)/g;

// The key inside a reference's braces, without its optional square brackets.
export const webhookSecretKey = (reference: string): string => {
  const key = reference.trim();
  return key.startsWith("[") && key.endsWith("]")
    ? key.slice(1, -1).trim()
    : key;
};

export const referencedWebhookSecrets = (text: string): string[] =>
  [...text.matchAll(WEBHOOK_SECRET_REFERENCE)].map((match) =>
    webhookSecretKey(match[2]),
  );
