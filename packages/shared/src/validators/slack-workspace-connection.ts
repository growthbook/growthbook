import { z } from "zod";
import { createBaseSchemaWithPrimaryKey } from "./base-model";

// GrowthBot is "assistant"; the separate notifications app is "notifications".
export const slackConnectionPurposes = ["assistant", "notifications"] as const;
export const slackConnectionPurposeSchema = z.enum(slackConnectionPurposes);
export type SlackConnectionPurpose = z.infer<
  typeof slackConnectionPurposeSchema
>;

export const slackWorkspaceConnectionSchema = createBaseSchemaWithPrimaryKey({
  teamId: z.string().min(1),
  purpose: slackConnectionPurposeSchema,
}).safeExtend({
  encryptedBotAccessToken: z.string().min(1),
  appId: z.string().optional(),
  teamName: z.string().optional(),
  enterpriseId: z.string().optional(),
  enterpriseName: z.string().optional(),
  botUserId: z.string().optional(),
  authedUserId: z.string().optional(),
  scope: z.string().optional(),
  isEnterpriseInstall: z.boolean().optional(),
  assistantEnabled: z.boolean().optional(),
  // GrowthBook user who last installed the app.
  installedByUserId: z.string().optional(),
});

export type SlackWorkspaceConnectionInterface = z.infer<
  typeof slackWorkspaceConnectionSchema
>;

export type SlackWorkspaceConnectionFrontEndInterface = Omit<
  SlackWorkspaceConnectionInterface,
  "encryptedBotAccessToken" | "organization"
>;
