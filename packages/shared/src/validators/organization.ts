import { z } from "zod";
import { paginationQueryFields } from "./shared";

import { namedSchema } from "./openapi-helpers";

export const roleRule = z.strictObject({
  role: z.string(),
  limitAccessByEnvironment: z.boolean(),
  environments: z.array(z.string()),
});

export const memberRoleInfo = z.strictObject({
  role: z.string(),
  limitAccessByEnvironment: z.boolean(),
  environments: z.array(z.string()),
  teams: z.array(z.string()).optional(),
  additionalRoles: z.array(roleRule).optional(),
});

export const projectMemberRole = memberRoleInfo.safeExtend({
  project: z.string(),
});

// Two entries for one project UNION rather than replace, granting more than was
// meant. `additionalRoles` is how a scope carries more than one role.
export const hasNoDuplicateProjects = (
  roles: { project: string }[] | undefined,
): boolean =>
  !roles || new Set(roles.map((r) => r.project)).size === roles.length;

export const DUPLICATE_PROJECT_ROLES_MESSAGE =
  "Only one rule per project. To grant more than one role in a project, add them to that rule's additionalRoles.";

export const memberRoleWithProjects = memberRoleInfo.safeExtend({
  projectRoles: z
    .array(projectMemberRole)
    .refine(hasNoDuplicateProjects, {
      message: DUPLICATE_PROJECT_ROLES_MESSAGE,
    })
    .optional(),
});

export const invite = memberRoleWithProjects.safeExtend({
  email: z.string(),
  key: z.string(),
  dateCreated: z.date(),
  invitedBy: z.string().optional(),
});

export const pendingMember = memberRoleWithProjects.safeExtend({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  dateCreated: z.date(),
});

export const member = memberRoleWithProjects.safeExtend({
  id: z.string(),
  dateCreated: z.date().optional(),
  externalId: z.string().optional(),
  managedByIdp: z.boolean().optional(),
  lastLoginDate: z.date().optional(),
});

export const expandedMemberInfo = {
  email: z.string(),
  name: z.string(),
  verified: z.boolean(),
  numTeams: z.number().optional(),
};

export const expandedMember = member.safeExtend(expandedMemberInfo);

// --- API validators (correspond to openapi YAML specs) ---

// Corresponds to schemas/Organization.yaml
export const apiOrganizationValidator = namedSchema(
  "Organization",
  z
    .object({
      id: z
        .string()
        .describe("The Growthbook unique identifier for the organization")
        .optional(),
      externalId: z
        .string()
        .describe(
          "An optional identifier that you use within your company for the organization",
        )
        .optional(),
      dateCreated: z
        .string()
        .meta({ format: "date-time" })
        .describe("The date the organization was created")
        .optional(),
      name: z.string().describe("The name of the organization").optional(),
      ownerEmail: z
        .string()
        .describe("The email address of the organization owner")
        .optional(),
    })
    .strict(),
);

export type ApiOrganization = z.infer<typeof apiOrganizationValidator>;

// Corresponds to payload-schemas/PostOrganizationPayload.yaml
const postOrganizationBody = z
  .object({
    name: z.string().describe("The name of the organization"),
    externalId: z
      .string()
      .describe(
        "An optional identifier that you use within your company for the organization",
      )
      .optional(),
    ownerEmail: z
      .string()
      .describe(
        "Email of an existing user to make the organization's first admin. Required with a super admin token",
      )
      .optional(),
  })
  .strict();

// Corresponds to payload-schemas/PutOrganizationPayload.yaml
const putOrganizationBody = z
  .object({
    name: z.string().describe("The name of the organization").optional(),
    externalId: z
      .string()
      .describe(
        "An optional identifier that you use within your company for the organization",
      )
      .optional(),
  })
  .strict();

const idParams = z
  .object({
    id: z.string().describe("The id of the requested resource"),
  })
  .strict();

export const listOrganizationsValidator = {
  bodySchema: z.never(),
  querySchema: z
    .object({
      search: z
        .string()
        .describe(
          "Search string to search organization names, owner emails, and external ids by",
        )
        .optional(),
      ...paginationQueryFields,
    })
    .strict(),
  paramsSchema: z.never(),
  responseSchema: z.intersection(
    z.object({
      organizations: z.array(apiOrganizationValidator),
    }),
    z.object({
      limit: z.coerce.number().int(),
      offset: z.coerce.number().int(),
      count: z.coerce.number().int(),
      total: z.coerce.number().int(),
      hasMore: z.boolean(),
      nextOffset: z.union([z.coerce.number().int(), z.null()]),
    }),
  ),
  summary:
    "Get all organizations (requires a super admin token on a multi-org Enterprise Plan)",
  operationId: "listOrganizations",
  tags: ["organizations"],
  method: "get" as const,
  path: "/organizations",
};

export const postOrganizationValidator = {
  bodySchema: postOrganizationBody,
  querySchema: z.never(),
  paramsSchema: z.never(),
  responseSchema: z
    .object({
      organization: apiOrganizationValidator,
    })
    .strict(),
  summary:
    "Create a single organization (requires a super admin token on a multi-org Enterprise Plan)",
  confirmation: ["settings.other"] as const,
  operationId: "postOrganization",
  tags: ["organizations"],
  method: "post" as const,
  path: "/organizations",
  exampleRequest: { body: { name: "My Subsidiary" } },
};

export const putOrganizationValidator = {
  bodySchema: putOrganizationBody,
  querySchema: z.never(),
  paramsSchema: idParams,
  responseSchema: z
    .object({
      organization: apiOrganizationValidator,
    })
    .strict(),
  summary:
    "Edit a single organization (requires a super admin token on a multi-org Enterprise Plan)",
  confirmation: ["settings.other"] as const,
  operationId: "putOrganization",
  tags: ["organizations"],
  method: "put" as const,
  path: "/organizations/:id",
  exampleRequest: {
    params: { id: "abc123" },
    body: { name: "My Subsidiary", externalId: "subsidiary-123" },
  },
};

/** Daily usage row from license server managed-clickhouse/daily-usage-for-org */
export const dailyUsageValidator = z
  .object({
    date: z.string(),
    requests: z.number(),
    bandwidth: z.number(),
    managedClickhouseEvents: z.number(),
    sessionReplays: z.number().optional(),
    eventForwarderEvents: z.number().optional(),
  })
  .strict();

export const dailyUsageForOrgResponseValidator = z
  .object({
    days: z.array(dailyUsageValidator),
  })
  .strict();

/** Daily CDN usage by SDK key from license server managed-clickhouse/daily-usage-by-key-for-org */
export const dailyUsageByKeyValidator = z
  .object({
    date: z.string(),
    key: z.string(),
    type: z.string(),
    requests: z.number(),
    bandwidth: z.number(),
  })
  .strict();

export const dailyUsageByKeyForOrgResponseValidator = z
  .object({
    rows: z.array(dailyUsageByKeyValidator),
  })
  .strict();
