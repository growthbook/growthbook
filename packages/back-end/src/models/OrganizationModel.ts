import mongoose, { FilterQuery } from "mongoose";
import uniqid from "uniqid";
import escapeRegExp from "lodash/escapeRegExp";
import { z } from "zod";
import {
  NEW_ORG_DEFAULT_CONFIDENCE_LEVEL,
  OWNER_JOB_TITLES,
  USAGE_INTENTS,
} from "shared/constants";
import { POLICIES, RESERVED_ROLE_IDS } from "shared/permissions";
import {
  DemographicData,
  Invite,
  Member,
  MemberRoleWithProjects,
  OrganizationInterface,
  OrganizationMessage,
  OrgMemberInfo,
  Role,
} from "shared/types/organization";
import { ApiOrganization } from "shared/validators";
import { getStampedOrgLimits } from "back-end/src/services/plan-limits";
import { upgradeOrganizationDoc } from "back-end/src/util/migrations";
import { IS_CLOUD } from "back-end/src/util/secrets";
import { getConfigOrganizationSettings } from "back-end/src/init/config";
import { NotFoundError } from "back-end/src/util/errors";
import {
  ToInterface,
  getCollection,
  removeMongooseFields,
} from "back-end/src/util/mongo.util";
import { ReqContext } from "back-end/types/request";

const baseMemberFields = {
  _id: false,
  role: String,
  dateCreated: Date,
  limitAccessByEnvironment: Boolean,
  environments: [String],
  additionalRoles: [
    {
      _id: false,
      role: String,
      limitAccessByEnvironment: Boolean,
      environments: [String],
    },
  ],
  projectRoles: [
    {
      _id: false,
      project: String,
      role: String,
      limitAccessByEnvironment: Boolean,
      environments: [String],
      additionalRoles: [
        {
          _id: false,
          role: String,
          limitAccessByEnvironment: Boolean,
          environments: [String],
        },
      ],
    },
  ],
  teams: [String],
  externalId: String,
  managedByIdp: Boolean,
};

const organizationSchema = new mongoose.Schema({
  id: {
    type: String,
    unique: true,
  },
  dateCreated: Date,
  verifiedDomain: String,
  externalId: String,
  url: String,
  name: String,
  ownerEmail: String,
  demographicData: {
    ownerJobTitle: {
      type: String,
      enum: Object.keys(OWNER_JOB_TITLES),
    },
    ownerUsageIntents: [
      {
        type: String,
        enum: Object.keys(USAGE_INTENTS),
      },
    ],
  },
  restrictLoginMethod: String,
  restrictAuthSubPrefix: String,
  autoApproveMembers: Boolean,
  isVercelIntegration: Boolean,
  members: [
    {
      ...baseMemberFields,
      id: String,
      lastLoginDate: Date,
    },
  ],
  invites: [
    {
      ...baseMemberFields,
      email: String,
      key: String,
      invitedBy: String,
    },
  ],
  pendingMembers: [
    {
      ...baseMemberFields,
      id: String,
      name: String,
      email: String,
    },
  ],
  messages: {
    required: false,
    type: [
      {
        _id: false,
        message: {
          required: true,
          type: String,
        },
        level: {
          required: true,
          type: String,
          enum: ["info", "warning", "danger"],
        },
      },
    ],
  },
  stripeCustomerId: String,
  discountCode: String,
  priceId: String,
  freeSeats: Number,
  disableSelfServeBilling: Boolean,
  freeTrialDate: Date,
  enterprise: Boolean,
  subscription: {
    id: String,
    qty: Number,
    trialEnd: Date,
    status: String,
    current_period_end: Number,
    cancel_at: Number,
    canceled_at: Number,
    cancel_at_period_end: Boolean,
    planNickname: String,
    priceId: String,
    hasPaymentMethod: Boolean,
  },
  licenseKey: String,
  connections: {
    slack: {
      team: String,
      token: String,
    },
  },
  settings: {},
  getStartedChecklistItems: [String],
  customRoles: {},
  deactivatedRoles: [],
  disabled: Boolean,
  suspended: Boolean,
  setupEventTracker: String,
  trackingDisabled: Boolean,
  limits: {
    maxProjects: Number,
    customEnvironments: Boolean,
    roleManagement: Boolean,
  },
});

organizationSchema.index({ "members.id": 1 });

const OrganizationModel = mongoose.model<OrganizationInterface>(
  "Organization",
  organizationSchema,
);
const COLLECTION = "organizations";

const toInterface: ToInterface<OrganizationInterface> = (doc) =>
  upgradeOrganizationDoc(removeMongooseFields(doc));

export async function createOrganization({
  email,
  userId,
  name,
  demographicData,
  url = "",
  verifiedDomain = "",
  externalId = "",
  isVercelIntegration = false,
  restrictLoginMethod,
}: {
  email: string;
  userId: string;
  name: string;
  demographicData?: DemographicData;
  url?: string;
  verifiedDomain?: string;
  externalId?: string;
  isVercelIntegration?: boolean;
  restrictLoginMethod?: string;
}) {
  // TODO: sanitize fields
  const doc = await OrganizationModel.create({
    ownerEmail: email,
    demographicData,
    name,
    url,
    verifiedDomain,
    externalId,
    invites: [],
    members: [
      {
        id: userId,
        role: "admin",
        dateCreated: new Date(),
        limitAccessByEnvironment: false,
        environments: [],
      },
    ],
    id: uniqid("org_"),
    dateCreated: new Date(),
    settings: {
      confidenceLevel: NEW_ORG_DEFAULT_CONFIDENCE_LEVEL,
      environments: [
        {
          id: "production",
          description: "",
          toggleOnList: true,
          defaultState: true,
        },
      ],
      killswitchConfirmation: true,
      runHealthTrafficQuery: true,
      autoExperiments: {
        visualEditor: false,
        urlRedirects: false,
        customJs: false,
        crossOriginRedirects: false,
      },
      // Default to the same attributes as the auto-wrapper for the Javascript SDK
      attributeSchema: [
        {
          property: "id",
          datatype: "string",
          hashAttribute: true,
          description: "Anonymous device ID",
        },
        { property: "url", datatype: "string" },
        { property: "path", datatype: "string" },
        { property: "host", datatype: "string" },
        { property: "query", datatype: "string" },
        { property: "deviceType", datatype: "enum", enum: "desktop,mobile" },
        {
          property: "browser",
          datatype: "enum",
          enum: "chrome,edge,firefox,safari,unknown",
        },
        { property: "utmSource", datatype: "string" },
        { property: "utmMedium", datatype: "string" },
        { property: "utmCampaign", datatype: "string" },
        { property: "utmTerm", datatype: "string" },
        { property: "utmContent", datatype: "string" },
      ],
      disablePrecomputedDimensions: false,
      showExperimentResultsValues: false,
      restApiBypassesReviews: false,
      requireRebaseBeforePublish: false,
      revertsBypassApproval: false,
      configsExtensibleByDefault: true,
      blockPublishOnSchemaError: true,
      requireReviews: [
        {
          requireReviewOn: false,
          resetReviewOnChange: false,
          environments: [],
          projects: [],
          featureRequireEnvironmentReview: true,
          featureRequireMetadataReview: false,
        },
      ],
    },
    getStartedChecklistItems: [],
    isVercelIntegration,
    ...(restrictLoginMethod ? { restrictLoginMethod } : {}),
    // Cloud stamps from the pricing-phase-1-limits flag; self-hosted uses defaults
    // so the limits for future orgs can be tuned without a deploy.
    limits: await getStampedOrgLimits(),
  });
  return toInterface(doc);
}

export async function findAllOrganizations(
  page: number,
  search: string,
  limit: number = 50,
  filter: FilterQuery<OrganizationInterface> = {},
  sort: "newest" | "members" = "newest",
) {
  const regex = new RegExp(escapeRegExp(search), "i");

  const searchQuery = search
    ? {
        $or: [
          { name: regex },
          { ownerEmail: regex },
          { id: regex },
          { externalId: regex },
          { verifiedDomain: regex },
        ],
      }
    : {};
  const hasFilter = Object.keys(filter).length > 0;
  const query = hasFilter ? { $and: [searchQuery, filter] } : searchQuery;

  const docs =
    sort === "members"
      ? await findPageByMemberCount(query, page, limit)
      : await OrganizationModel.find(query)
          .sort({ _id: -1 })
          .skip((page - 1) * limit)
          .limit(limit);

  const total = await (search || hasFilter
    ? OrganizationModel.find(query).countDocuments()
    : OrganizationModel.find().estimatedDocumentCount());

  return { organizations: docs.map(toInterface), total };
}

// Ranks on IDs and member counts only, so member arrays stay out of the sort
async function findPageByMemberCount(
  query: FilterQuery<OrganizationInterface>,
  page: number,
  limit: number,
) {
  const ranked = await getCollection(COLLECTION)
    .aggregate<{ id: string }>([
      { $match: query },
      {
        $project: {
          id: 1,
          memberCount: { $size: { $ifNull: ["$members", []] } },
        },
      },
      { $sort: { memberCount: -1, _id: -1 } },
      { $skip: (page - 1) * limit },
      { $limit: limit },
    ])
    .toArray();
  const ids = ranked.map((d) => d.id);
  const docs = await getCollection(COLLECTION)
    .find({ id: { $in: ids } })
    .toArray();
  return ids.flatMap((id) => docs.filter((d) => d.id === id));
}

export async function findOrganizationById(id: string) {
  // Global collection: an object here would act as a query operator
  if (id && typeof id !== "string") return null;
  const doc = await getCollection(COLLECTION).findOne({ id });
  return doc ? toInterface(doc) : null;
}

type DeletableKeys = Extract<
  keyof OrganizationInterface,
  "restrictLoginMethod"
>;

// One positional pull per record that carries the rule, so concurrent edits
// to other members, invites, or pending members are untouched. The single
// positional operator is the one every supported Mongo-compatible backend has.
export async function removeProjectRolesForProject(
  org: OrganizationInterface,
  projectId: string,
) {
  const hasRule = (record: { projectRoles?: { project: string }[] }) =>
    !!record.projectRoles?.some((rule) => rule.project === projectId);
  const pull = (field: string, match: Record<string, string>) =>
    OrganizationModel.updateOne(
      { id: org.id, ...match },
      { $pull: { [`${field}.$.projectRoles`]: { project: projectId } } },
    );
  await Promise.all([
    ...org.members
      .filter(hasRule)
      .map((m) => pull("members", { "members.id": m.id })),
    ...(org.invites ?? [])
      .filter(hasRule)
      .map((i) => pull("invites", { "invites.key": i.key })),
    ...(org.pendingMembers ?? [])
      .filter(hasRule)
      .map((p) => pull("pendingMembers", { "pendingMembers.id": p.id })),
  ]);
}

export async function updateOrganization(
  id: string,
  update: Partial<OrganizationInterface>,
  unset?: Partial<Record<DeletableKeys, 1>>,
) {
  await OrganizationModel.updateOne(
    {
      id,
    },
    {
      $set: update,
      ...(unset ? { $unset: unset } : {}),
    },
  );
}

function getAvailableSeatFilter(maxSeats: number | null) {
  if (maxSeats === null) return {};

  const uniqueMemberIds = {
    $setUnion: [
      {
        $map: {
          input: { $ifNull: ["$members", []] },
          as: "member",
          in: "$$member.id",
        },
      },
      [],
    ],
  };
  const uniqueInviteEmails = {
    $setUnion: [
      {
        $map: {
          input: { $ifNull: ["$invites", []] },
          as: "invite",
          in: "$$invite.email",
        },
      },
      [],
    ],
  };

  return {
    $expr: {
      $lt: [
        {
          $add: [{ $size: uniqueMemberIds }, { $size: uniqueInviteEmails }],
        },
        maxSeats,
      ],
    },
  };
}

export async function addOrganizationMemberIfSeatAvailable(
  organizationId: string,
  member: Member,
  maxSeats: number | null,
) {
  const doc = await OrganizationModel.findOneAndUpdate(
    {
      id: organizationId,
      "members.id": { $ne: member.id },
      ...getAvailableSeatFilter(maxSeats),
    },
    {
      $push: { members: member },
      $pull: { pendingMembers: { id: member.id } },
    },
    { new: true },
  );

  return doc ? toInterface(doc) : null;
}

export async function addOrganizationInviteIfSeatAvailable(
  organizationId: string,
  invite: Invite,
  maxSeats: number | null,
) {
  const doc = await OrganizationModel.findOneAndUpdate(
    {
      id: organizationId,
      "invites.email": { $ne: invite.email },
      ...getAvailableSeatFilter(maxSeats),
    },
    {
      $push: { invites: invite },
    },
    { new: true },
  );

  return doc ? toInterface(doc) : null;
}

export async function acceptOrganizationInvite(
  organizationId: string,
  inviteKey: string,
  member: Member,
) {
  const doc = await OrganizationModel.findOneAndUpdate(
    {
      id: organizationId,
      "invites.key": inviteKey,
      "members.id": { $ne: member.id },
    },
    {
      $pull: {
        invites: { key: inviteKey },
        pendingMembers: { id: member.id },
      },
      $push: { members: member },
    },
    { new: true },
  );

  return doc ? toInterface(doc) : null;
}

export async function getAllOrgMemberInfoInDb(): Promise<OrgMemberInfo[]> {
  if (IS_CLOUD) {
    throw new Error("getAllOrgMemberInfoInDb() is not supported on cloud");
  }
  return await OrganizationModel.find(
    {},
    {
      id: 1,
      "invites.email": 1,
      "members.id": 1,
      "members.role": 1,
      "members.projectRoles.role": 1,
      "members.teams": 1,
    },
  );
}

export async function getSelfHostedOrganization() {
  if (IS_CLOUD) {
    throw new Error("getSelfHostedOrganization() is not supported on cloud");
  }

  const doc = await OrganizationModel.findOne();
  return doc ? toInterface(doc) : null;
}

export async function hasOrganization() {
  const res = await getCollection(COLLECTION).findOne();
  return !!res;
}

export async function findOrganizationsByMemberId(userId: string) {
  const docs = await getCollection(COLLECTION)
    .find({
      members: {
        $elemMatch: {
          id: userId,
        },
      },
      disabled: { $ne: true },
    })
    .toArray();
  return docs.map(toInterface);
}

export async function findOrganizationsByMemberIds(userId: string[]) {
  const docs = await getCollection(COLLECTION)
    .find({
      members: {
        $elemMatch: {
          id: { $in: userId },
        },
      },
      disabled: { $ne: true },
    })
    .toArray();
  return docs.map(toInterface);
}

export async function findOrganizationByInviteKey(key: string) {
  if (key && typeof key !== "string") return null;
  const doc = await OrganizationModel.findOne({
    "invites.key": key,
    disabled: { $ne: true },
    suspended: { $ne: true },
  });
  return doc ? toInterface(doc) : null;
}

export async function getOrganizationFromSlackTeam(teamId: string) {
  const organization = await OrganizationModel.findOne({
    "connections.slack.team": teamId,
  });
  if (!organization) {
    throw new Error("Unknown slack team id");
  }

  return toInterface(organization);
}

export async function getOrganizationsWithNorthStars() {
  const withNorthStars = await OrganizationModel.find({
    "settings.northStar.metricIds": {
      $exists: true,
      $ne: [],
    },
  });
  return withNorthStars.map(toInterface);
}

// For the retention job: the orgs that opted in to result retention. A value
// in config.yml overrides every org's stored setting, as it does on reads.
export async function getOrganizationIdsWithProductAnalyticsRetention(): Promise<
  string[]
> {
  const fromConfig =
    getConfigOrganizationSettings().productAnalyticsResultRetentionEnabled;
  if (fromConfig === false) return [];
  const docs = await OrganizationModel.find(
    fromConfig
      ? {}
      : { "settings.productAnalyticsResultRetentionEnabled": true },
    { id: 1 },
  ).lean();
  return docs.map((d) => d.id);
}

export async function findOrganizationsByDomain(domain: string) {
  const docs = await OrganizationModel.find({
    verifiedDomain: domain,
    disabled: { $ne: true },
    suspended: { $ne: true },
  });
  return docs.map(toInterface);
}

export async function setOrganizationMessages(
  orgId: string,
  messages: OrganizationMessage[],
): Promise<void> {
  await OrganizationModel.updateOne(
    {
      id: orgId,
    },
    { messages },
    {
      runValidators: true,
    },
  );
}

// Fresh read for writers whose request context may predate AI being turned off
export async function isOrganizationAIEnabled(orgId: string): Promise<boolean> {
  return !!(await findOrganizationById(orgId))?.settings?.aiEnabled;
}

export async function disableOrganizationAI(orgId: string): Promise<void> {
  await OrganizationModel.updateOne(
    { id: orgId },
    { $set: { "settings.aiEnabled": false } },
  );
}

export function toOrganizationApiInterface(
  org: OrganizationInterface,
): ApiOrganization {
  const { id, externalId, name, ownerEmail, dateCreated } = org;
  return {
    id,
    externalId,
    name,
    ownerEmail,
    dateCreated: dateCreated?.toISOString() || "",
  };
}

export async function updateMember(
  org: OrganizationInterface,
  userId: string,
  updates: Partial<Member>,
) {
  if (updates.id) throw new Error("Cannot update member id");

  const member = org.members.find((m) => m.id === userId);

  if (!member) throw new Error("Member not found");

  await updateOrganization(org.id, {
    members: org.members.map((m) => {
      if (m.id === userId) {
        return {
          ...m,
          ...updates,
        };
      }
      return m;
    }),
  });
}

// Policies are the only grant mechanism — `.strict()` rejects a stray
// `permissions` array loudly rather than persisting a grant that does nothing.
export const customRoleValidator = z
  .object({
    id: z.string().min(2).max(64),
    description: z.string().max(100),
    policies: z.array(z.enum(POLICIES)),
    displayName: z.string().max(64).optional(),
  })
  .strict();

export async function addCustomRole(org: OrganizationInterface, role: Role) {
  // Basic Validation
  role = customRoleValidator.parse(role);

  // Make sure role id is not reserved
  if (RESERVED_ROLE_IDS.includes(role.id)) {
    throw new Error("That role id is reserved and cannot be used");
  }

  // Make sure role id doesn't start with gbDefault_ prefix
  if (role.id.startsWith("gbDefault_")) {
    throw new Error(
      "Role id cannot start with 'gbDefault_' as this prefix is reserved for default roles",
    );
  }

  // Make sure role id is not already in use
  if (org.customRoles?.find((r) => r.id === role.id)) {
    throw new Error("That role id already exists");
  }

  // Validate custom role id format
  if (!/^[a-zA-Z0-9_]+$/.test(role.id)) {
    throw new Error(
      "Role id must only include letters, numbers, and underscores.",
    );
  }

  const customRoles = [...(org.customRoles || [])];
  customRoles.push(role);

  await updateOrganization(org.id, { customRoles });
}

export async function editCustomRole(
  org: OrganizationInterface,
  id: string,
  updates: Omit<Role, "id">,
) {
  // Validation
  updates = customRoleValidator.omit({ id: true }).parse(updates);

  let found = false;
  const newCustomRoles = (org.customRoles || []).map((role) => {
    if (role.id === id) {
      found = true;
      return {
        ...role,
        ...updates,
      };
    }
    return role;
  });

  if (!found) {
    throw new NotFoundError("Role not found");
  }

  await updateOrganization(org.id, { customRoles: newCustomRoles });
}

function usingRole(member: MemberRoleWithProjects, role: string): boolean {
  // Stored data can predate validation, so treat a non-array list as empty.
  const asArray = <T>(v: T[] | undefined): T[] => (Array.isArray(v) ? v : []);
  return (
    member.role === role ||
    asArray(member.additionalRoles).some((r) => r.role === role) ||
    asArray(member.projectRoles).some(
      (pr) =>
        pr.role === role ||
        asArray(pr.additionalRoles).some((r) => r.role === role),
    )
  );
}

export async function removeCustomRole(context: ReqContext, id: string) {
  // Make sure the id isn't the org's default
  if (
    context.org.settings?.defaultRole &&
    usingRole(context.org.settings.defaultRole, id)
  ) {
    throw new Error(
      "Cannot delete role. This role is set as the organization's default role.",
    );
  }
  // Make sure no members, invites, pending members, api keys, or teams are using the role
  if (context.org.members.some((m) => usingRole(m, id))) {
    throw new Error("Role is currently being used by at least one member");
  }
  if (context.org.pendingMembers?.some((m) => usingRole(m, id))) {
    throw new Error(
      "Role is currently being used by at least one pending member",
    );
  }
  if (context.org.invites?.some((m) => usingRole(m, id))) {
    throw new Error(
      "Role is currently being used by at least one invited member",
    );
  }
  if (context.teams.some((team) => usingRole(team, id))) {
    throw new Error("Role is currently being used by at least one team");
  }
  // PATs are invisible to admins; a deleted role just fails closed for them.
  if (
    (await context.models.apiKeys.dangerousGetAllApiKeysInOrg()).some(
      (key) => !key.userId && key.role === id,
    )
  ) {
    throw new Error("Role is currently being used by at least one API key");
  }

  const newCustomRoles = (context.org.customRoles || []).filter(
    (role) => role.id !== id,
  );

  if (newCustomRoles.length === (context.org.customRoles || []).length) {
    throw new NotFoundError("Role not found");
  }

  const updates: Partial<OrganizationInterface> = {
    customRoles: newCustomRoles,
  };

  if (context.org.deactivatedRoles?.includes(id)) {
    updates.deactivatedRoles = context.org.deactivatedRoles.filter(
      (r) => r !== id,
    );
  }

  await updateOrganization(context.org.id, updates);
}

export async function deactivateRoleById(
  org: OrganizationInterface,
  id: string,
) {
  if (
    !RESERVED_ROLE_IDS.includes(id) &&
    !org.customRoles?.some((role) => role.id === id)
  ) {
    throw new NotFoundError(`Unable to find role id ${id}`);
  }

  const deactivatedRoles = new Set<string>(org.deactivatedRoles);
  deactivatedRoles.add(id);

  await updateOrganization(org.id, {
    deactivatedRoles: Array.from(deactivatedRoles),
  });
}

export async function activateRoleById(org: OrganizationInterface, id: string) {
  if (!org.deactivatedRoles || !org.deactivatedRoles?.includes(id)) {
    throw new Error("Cannot activate a role that isn't deactivated");
  }

  const newDeactivatedRoles = org.deactivatedRoles.filter(
    (role) => role !== id,
  );

  await updateOrganization(org.id, { deactivatedRoles: newDeactivatedRoles });
}

export async function addGetStartedChecklistItem(id: string, item: string) {
  await OrganizationModel.updateOne(
    {
      id,
    },
    {
      $addToSet: { getStartedChecklistItems: item },
    },
  );
}
