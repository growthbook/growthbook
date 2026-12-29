import { postOrganizationValidator } from "shared/validators";
import {
  createApiRequestHandler,
  validateIsSuperUserRequest,
} from "back-end/src/util/handler";
import { getUserByEmail } from "back-end/src/models/UserModel";
import {
  createOrganization,
  toOrganizationApiInterface,
} from "back-end/src/models/OrganizationModel";

export const postOrganization = createApiRequestHandler(
  postOrganizationValidator,
)(async (req) => {
  const user = await validateIsSuperUserRequest(req, "create");

  const { name, externalId, ownerEmail } = req.body;

  // A super admin token has no user of its own to make the owner
  const owner = ownerEmail ? await getUserByEmail(ownerEmail) : user;
  if (!owner?.email) {
    throw Error(
      ownerEmail
        ? `No user found with the email ${ownerEmail}`
        : "ownerEmail is required when using a super admin token",
    );
  }

  if (name.length < 3) {
    throw Error("Name length must be at least 3 characters");
  }
  if (name.length > 60) {
    throw Error("Name length must be at most 60 characters");
  }

  const org = await createOrganization({
    email: owner.email,
    userId: owner.id,
    externalId,
    name,
  });

  return {
    organization: toOrganizationApiInterface(org),
  };
});
