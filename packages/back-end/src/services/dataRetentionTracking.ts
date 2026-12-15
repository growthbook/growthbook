import type {
  OrganizationInterface,
  OrganizationSettings,
} from "shared/types/organization";
import { ReqContext } from "back-end/types/request";
import {
  getBackendFeatureValue,
  getTrustedOrgAttributes,
  trackEventForContext,
} from "back-end/src/services/growthbook";
import { IS_CLOUD } from "back-end/src/util/secrets";

// The retention policies an org admin can turn on, by their setting
const DATA_RETENTION_POLICIES = [
  {
    setting: "productAnalyticsResultRetentionEnabled",
    policy: "productAnalyticsResults",
  },
  { setting: "aiChatRetentionEnabled", policy: "aiChats" },
] as const;

// Cloud rolls the policies out behind a flag. The UI hides them while it's
// off, so the server refuses the same opt-in from a direct request. Turning a
// policy off is always allowed.
export function isDataRetentionOptInBlocked(
  org: OrganizationInterface,
  after: OrganizationSettings | undefined,
  isCloud: boolean = IS_CLOUD,
): boolean {
  if (!isCloud) return false;
  const turnsOn = DATA_RETENTION_POLICIES.some(
    ({ setting }) => !!after?.[setting] && !org.settings?.[setting],
  );
  return (
    turnsOn &&
    !getBackendFeatureValue(
      "data-retention-settings",
      false,
      getTrustedOrgAttributes(org),
    )
  );
}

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
