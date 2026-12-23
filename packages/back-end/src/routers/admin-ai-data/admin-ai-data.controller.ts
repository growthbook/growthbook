import type { Response } from "express";
import { hasSuperAdminPermission } from "shared/permissions";
import type { AuthRequest } from "back-end/src/types/AuthRequest";
import { getOrganizationById } from "back-end/src/services/organizations";
import { dangerousClearOrganizationAIData } from "back-end/src/services/organizationAIData";
import { auditDetailsDelete } from "back-end/src/services/audit";
import { getConfigOrganizationSettings } from "back-end/src/init/config";

export async function deleteOrganizationAIData(
  req: AuthRequest<null, { orgId: string }>,
  res: Response,
) {
  if (!hasSuperAdminPermission(req.superAdmin, "suspend")) {
    return res.status(403).json({
      status: 403,
      message: "This action requires the suspend super admin permission",
    });
  }

  const org = await getOrganizationById(req.params.orgId);
  if (!org) {
    return res.status(404).json({
      status: 404,
      message: "Organization not found",
    });
  }

  // config.yml settings override the database on every read, so AI can't be turned off here
  if (getConfigOrganizationSettings().aiEnabled) {
    return res.status(400).json({
      status: 400,
      message:
        "AI is turned on in config.yml. Turn it off there before clearing AI data.",
    });
  }

  const { turnedOffAI, deleted } = await dangerousClearOrganizationAIData(org);

  await req.audit({
    event: "organization.clearAIData",
    entity: { object: "organization", id: org.id, name: org.name },
    details: auditDetailsDelete(deleted, { turnedOffAI }),
  });

  res.status(200).json({ status: 200, turnedOffAI, deleted });
}
