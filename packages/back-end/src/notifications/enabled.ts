import type { Context } from "back-end/src/models/BaseModel";
import {
  getBackendFeatureValue,
  getTrustedOrgAttributes,
} from "back-end/src/services/growthbook";

export function notificationsEnabled(ctx: Context): boolean {
  return getBackendFeatureValue(
    "notification-center",
    false,
    getTrustedOrgAttributes(ctx.org),
  );
}
