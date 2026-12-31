import { RequestHandler } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import type { Context } from "back-end/src/models/BaseModel";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import {
  getBackendFeatureValue,
  getTrustedOrgAttributes,
} from "back-end/src/services/growthbook";

// REST API requests have no `gb`, so the flag is read for the organization.
export function notificationCenterOn({
  gb,
  org,
}: {
  gb?: AuthRequest["gb"];
  org?: OrganizationInterface;
}): boolean {
  if (gb) return !!gb.getFeatureValue("approvals-and-notifications-v3", false);
  return (
    !!org &&
    getBackendFeatureValue(
      "approvals-and-notifications-v3",
      false,
      getTrustedOrgAttributes(org),
    )
  );
}

export function notificationCenterOnFor(context: Context): boolean {
  return notificationCenterOn({
    gb: (context.req as AuthRequest | undefined)?.gb,
    org: context.org,
  });
}

export const requireNotificationCenter: RequestHandler = (req, res, next) => {
  const { gb, organization } = req as AuthRequest;
  if (!notificationCenterOn({ gb, org: organization })) {
    res.status(404).json({ status: 404, message: "Not found" });
    return;
  }
  next();
};
