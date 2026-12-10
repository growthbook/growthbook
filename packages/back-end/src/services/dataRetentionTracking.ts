import type { OrganizationSettings } from "shared/types/organization";
import { ReqContext } from "back-end/types/request";
import { trackEventForContext } from "back-end/src/services/growthbook";

// The retention policies an org admin can turn on, by their setting
const DATA_RETENTION_POLICIES = [
  {
    setting: "productAnalyticsResultRetentionEnabled",
    policy: "productAnalyticsResults",
  },
  { setting: "aiChatRetentionEnabled", policy: "aiChats" },
] as const;

// Records each policy an admin turned on or off, so we can see who opted in
export function trackDataRetentionPolicyChanges(
  context: ReqContext,
  before: OrganizationSettings | undefined,
  after: OrganizationSettings | undefined,
) {
  for (const { setting, policy } of DATA_RETENTION_POLICIES) {
    const enabled = !!after?.[setting];
    if (!!before?.[setting] === enabled) continue;
    trackEventForContext(context, "Data Retention Policy Changed", {
      policy,
      enabled,
    });
  }
}
