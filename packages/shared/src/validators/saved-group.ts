import { z } from "zod";
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_SAVED_GROUP_DESCRIPTION_LENGTH,
} from "shared/constants";
import {
  ownerEmailField,
  ownerField,
  ownerInputField,
  optionalOwnerInputField,
} from "./owner-field";
import {
  apiPaginationFieldsValidator,
  paginationQueryFields,
  ignoreWarningsBodyField,
  publishBypassedGatesField,
} from "./shared";

import { namedSchema } from "./openapi-helpers";
import {
  SAVED_GROUP_DESCRIPTION,
  SAVED_GROUP_NAME_DESCRIPTION,
} from "./api-field-descriptions";
import { PUBLISH_OVERRIDE_ACTIONS } from "./confirmations";

export const savedGroupTypeValidator = z.enum(["condition", "list", "remote"]);

/** What one environment uses instead of the group's defaults. */
export const savedGroupEnvironmentOverrideValidator = z
  .object({
    // Remote groups: the upload this environment loads; null loads no IDs, so
    // the group matches nobody there.
    uploadVersion: z.number().int().positive().nullable(),
  })
  .strict();

/** Environment ID → override. Environments without one use the defaults. */
export const savedGroupEnvironmentOverridesValidator = z.record(
  z.string(),
  savedGroupEnvironmentOverrideValidator,
);

// Empty values or condition count as unset.
function refineRemoteSavedGroupBody(
  body: {
    type?: z.infer<typeof savedGroupTypeValidator>;
    attributeKey?: string;
    values?: string[];
    condition?: string;
  },
  ctx: z.RefinementCtx,
): void {
  if (body.type !== "remote") return;
  if (!body.attributeKey) {
    ctx.addIssue({
      code: "custom",
      message: "attributeKey is required for remote Saved Groups",
      path: ["attributeKey"],
    });
  }
  if (body.values?.length) {
    ctx.addIssue({
      code: "custom",
      message: "values are not allowed for remote Saved Groups",
      path: ["values"],
    });
  }
  if (body.condition) {
    ctx.addIssue({
      code: "custom",
      message: "condition is not allowed for remote Saved Groups",
      path: ["condition"],
    });
  }
}

export const savedGroupValidator = z
  .object({
    id: z.string(),
    organization: z.string(),
    groupName: z.string(),
    owner: ownerField,
    type: savedGroupTypeValidator,
    condition: z.string().optional(),
    attributeKey: z.string().optional(),
    values: z.array(z.string()).optional(),
    dateUpdated: z.date(),
    dateCreated: z.date(),
    description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
    projects: z.array(z.string()).optional(),
    useEmptyListGroup: z.boolean().optional(),
    archived: z.boolean().optional(),
    // Remote groups: the upload whose IDs the group uses
    currentUploadVersion: z.number().int().positive().optional(),
    environmentOverrides: savedGroupEnvironmentOverridesValidator.optional(),
  })
  .strict();

// Single source of truth for the saved-group fields that revision-aware code
// paths (revert, applyChanges, etc.) are allowed to mutate. Derived from
// savedGroupValidator so it cannot drift from the schema.
export const savedGroupUpdatableFieldsSchema = savedGroupValidator.pick({
  groupName: true,
  owner: true,
  values: true,
  condition: true,
  attributeKey: true,
  description: true,
  projects: true,
  useEmptyListGroup: true,
  archived: true,
  currentUploadVersion: true,
  environmentOverrides: true,
});

export const postSavedGroupBodyValidator = z
  .object({
    groupName: z.string(),
    owner: ownerInputField,
    type: savedGroupTypeValidator,
    condition: z.string().optional(),
    attributeKey: z.string().optional(),
    values: z.string().array().optional(),
    description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
    projects: z.string().array().optional(),
  })
  .superRefine(refineRemoteSavedGroupBody);

export const putSavedGroupBodyValidator = z.object({
  groupName: z.string().optional(),
  owner: ownerInputField.optional(),
  values: z.string().array().optional(),
  condition: z.string().optional(),
  currentUploadVersion: z.number().int().positive().optional(),
  environmentOverrides: savedGroupEnvironmentOverridesValidator.optional(),
  description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
  projects: z.string().array().optional(),
  archived: z.boolean().optional(),
  // The fields as the editor loaded them; a save is rejected when one of them
  // has since changed. Condition and value lists can't be merged granularly,
  // so this only flags them for the user to decide.
  baseline: z
    .object({
      groupName: z.string(),
      owner: ownerInputField,
      values: z.string().array(),
      condition: z.string(),
      // null when the group didn't use an upload yet
      currentUploadVersion: z.number().int().positive().nullable(),
      environmentOverrides: savedGroupEnvironmentOverridesValidator,
      description: z.string(),
      projects: z.string().array(),
    })
    .partial()
    .optional(),
});

// --- External API validators (correspond to YAML specs) ---

const apiSavedGroupUploadRef = z.object({
  version: z.number().int(),
  dateCreated: z.string().meta({ format: "date-time" }),
  numeric: z
    .boolean()
    .describe(
      "Whether the group's attribute is a number. Loaders store number IDs in their shortest form, String(Number(id)).",
    ),
});

// Corresponds to schemas/SavedGroup.yaml
export const apiSavedGroupValidator = namedSchema(
  "SavedGroup",
  z
    .object({
      id: z.string(),
      type: savedGroupTypeValidator,
      dateCreated: z.string().meta({ format: "date-time" }),
      dateUpdated: z.string().meta({ format: "date-time" }),
      name: z.string(),
      owner: ownerField.optional(),
      ownerEmail: ownerEmailField,
      condition: z
        .string()
        .describe(
          "When type = 'condition', this is the JSON-encoded condition for the group",
        )
        .optional(),
      attributeKey: z
        .string()
        .describe(
          "When type = 'list' or 'remote', this is the attribute key the group is based on",
        )
        .optional(),
      values: z
        .array(z.string())
        .describe(
          "When type = 'list', this is the list of values for the attribute key",
        )
        .optional(),
      description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
      projects: z.array(z.string()).optional(),
      archived: z.boolean().optional(),
      useEmptyListGroup: z.boolean().optional(),
      currentUploadVersion: z
        .number()
        .int()
        .describe(
          "When type = 'remote', the version of the upload the group uses. Absent when it uses none.",
        )
        .optional(),
      currentUpload: apiSavedGroupUploadRef
        .nullable()
        .describe(
          "When type = 'remote', the upload whose IDs the group uses, or null if it has none. Loaders load this version unless their environment has an override.",
        )
        .optional(),
      environmentOverrides: z
        .record(
          z.string(),
          z
            .object({
              uploadVersion: z
                .number()
                .int()
                .nullable()
                .describe(
                  "The upload this environment uses, or null for no IDs (the group matches nobody there).",
                ),
              upload: apiSavedGroupUploadRef
                .nullable()
                .describe(
                  "The upload this environment uses, or null for no IDs. Loaders serving this environment load this version. Included by the saved group endpoints, not in webhook events.",
                )
                .optional(),
            })
            .strict(),
        )
        .describe(
          "When type = 'remote', what each environment uses instead of `currentUpload`, keyed by environment ID. Environments not listed use `currentUpload`.",
        )
        .optional(),
    })
    .strict(),
);

export type ApiSavedGroup = z.infer<typeof apiSavedGroupValidator>;

// Post body from postSavedGroup.yaml requestBody
const postSavedGroupBody = z
  .object({
    name: z.string().describe(SAVED_GROUP_NAME_DESCRIPTION),
    description: z
      .string()
      .max(MAX_SAVED_GROUP_DESCRIPTION_LENGTH)
      .describe(SAVED_GROUP_DESCRIPTION)
      .optional(),
    type: savedGroupTypeValidator
      .describe(
        "The type of Saved Group (inferred from other arguments if missing)",
      )
      .optional(),
    condition: z
      .string()
      .describe(
        "When type = 'condition', this is the JSON-encoded condition for the group",
      )
      .optional(),
    attributeKey: z
      .string()
      .describe(
        "When type = 'list' or 'remote', this is the attribute key the group is based on",
      )
      .optional(),
    values: z
      .array(z.string())
      .describe(
        "When type = 'list', this is the list of values for the attribute key",
      )
      .optional(),
    owner: optionalOwnerInputField,
    projects: z.array(z.string()).optional(),
    bypassApproval: z
      .boolean()
      .describe(
        "Set to true to create the live Saved Group without approval. The caller must have Bypass draft approvals access in every assigned Project. This field has no effect when approval is not required.",
      )
      .optional(),
  })
  .strict()
  .superRefine(refineRemoteSavedGroupBody);

// Update body from updateSavedGroup.yaml requestBody
const updateSavedGroupBody = z
  .object({
    name: z.string().describe(SAVED_GROUP_NAME_DESCRIPTION).optional(),
    // No `.max()`: the handler only checks a changed description, so a client
    // echoing back an older, longer description still succeeds.
    description: z.string().describe(SAVED_GROUP_DESCRIPTION).optional(),
    condition: z
      .string()
      .describe(
        "When type = 'condition', this is the JSON-encoded condition for the group",
      )
      .optional(),
    values: z
      .array(z.string())
      .describe(
        "When type = 'list', this is the list of values for the attribute key",
      )
      .optional(),
    owner: ownerInputField.optional(),
    projects: z.array(z.string()).optional(),
    currentUploadVersion: z
      .number()
      .int()
      .positive()
      .describe(
        "When type = 'remote', the upload whose IDs the group uses. Must be a valid upload of this group.",
      )
      .optional(),
    environmentOverrides: z
      .record(z.string(), savedGroupEnvironmentOverrideValidator.nullable())
      .describe(
        "When type = 'remote', changes the upload some environments use. Each key is an environment ID: `{ uploadVersion: 13 }` uses that upload there, `{ uploadVersion: null }` loads no IDs there, and `null` goes back to the default upload. Environments not listed keep their current upload.",
      )
      .optional(),
    bypassApproval: z
      .boolean()
      .describe(
        "Set to true to update the live Saved Group without approval. The caller must have Bypass draft approvals access in every current and destination Project. This field has no effect when approval is not required.",
      )
      .optional(),
  })
  .strict();

const idParams = z
  .object({
    id: z.string().describe("The id of the requested resource"),
  })
  .strict();

export const listSavedGroupsValidator = {
  bodySchema: z.never(),
  querySchema: z
    .object({
      ...paginationQueryFields,
      type: savedGroupTypeValidator
        .describe("Only list Saved Groups of this type")
        .optional(),
    })
    .strict(),
  paramsSchema: z.never(),
  responseSchema: z.intersection(
    z.object({
      savedGroups: z.array(apiSavedGroupValidator),
    }),
    apiPaginationFieldsValidator,
  ),
  summary: "Get all saved group",
  operationId: "listSavedGroups",
  tags: ["saved-groups"],
  method: "get" as const,
  path: "/saved-groups",
};

export const postSavedGroupValidator = {
  bodySchema: postSavedGroupBody,
  querySchema: z.never(),
  paramsSchema: z.never(),
  responseSchema: z
    .object({
      savedGroup: apiSavedGroupValidator,
    })
    .strict(),
  summary: "Create a single saved group",
  confirmation: ["savedGroup.create"] as const,
  operationId: "postSavedGroup",
  tags: ["saved-groups"],
  method: "post" as const,
  path: "/saved-groups",
  exampleRequest: {
    body: {
      name: "Internal users",
      values: ["userId-123", "userId-345", "userId-678"],
      attributeKey: "userId",
      owner: "",
    },
  },
};

export const getSavedGroupValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: idParams,
  responseSchema: z
    .object({
      savedGroup: apiSavedGroupValidator,
    })
    .strict(),
  summary: "Get a single saved group",
  operationId: "getSavedGroup",
  tags: ["saved-groups"],
  method: "get" as const,
  path: "/saved-groups/:id",
  exampleRequest: { params: { id: "abc123" } },
};

export const updateSavedGroupValidator = {
  bodySchema: updateSavedGroupBody,
  querySchema: z.never(),
  paramsSchema: idParams,
  responseSchema: z
    .object({
      savedGroup: apiSavedGroupValidator,
      // An update lands a live revision, so it can also step over an approval
      // requirement — reported like every other publish surface.
      bypassedGates: publishBypassedGatesField,
    })
    .strict(),
  summary: "Partially update a single saved group",
  description:
    "Applies the change immediately and records it as a published revision, so it appears in history and fires revision webhooks. When the organization requires approvals, open a draft instead or pass `bypassApproval` with the bypass permission.",
  confirmation: ["savedGroup.publish", ...PUBLISH_OVERRIDE_ACTIONS] as const,
  operationId: "updateSavedGroup",
  tags: ["saved-groups"],
  method: "post" as const,
  path: "/saved-groups/:id",
  exampleRequest: {
    params: { id: "abc123" },
    body: { values: ["userId-123", "userId-345"] },
  },
};

export const archiveSavedGroupValidator = {
  bodySchema: z.object({ ignoreWarnings: ignoreWarningsBodyField }).strict(),
  querySchema: z.never(),
  paramsSchema: idParams,
  responseSchema: z
    .object({
      savedGroup: apiSavedGroupValidator,
      bypassedGates: publishBypassedGatesField,
    })
    .strict(),
  summary: "Archive a single saved group",
  description:
    'Archives a Saved Group. If it is still referenced by a Feature Flag, experiment, or another Saved Group, the API returns 422 with the affected references. Send `"ignoreWarnings": true` to acknowledge those references and continue. When approval is required, create and publish an archive revision instead, or use a caller with Bypass draft approvals access. A successful response lists any skipped gates in `bypassedGates`.',
  confirmation: ["savedGroup.archive", ...PUBLISH_OVERRIDE_ACTIONS] as const,
  confirmationInHandler: true,
  operationId: "archiveSavedGroup",
  tags: ["saved-groups"],
  method: "post" as const,
  path: "/saved-groups/:id/archive",
  exampleRequest: { params: { id: "abc123" } },
};

export const unarchiveSavedGroupValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: idParams,
  responseSchema: z
    .object({
      savedGroup: apiSavedGroupValidator,
      bypassedGates: publishBypassedGatesField,
    })
    .strict(),
  summary: "Unarchive a single saved group",
  description:
    "Unarchives a Saved Group. When approval is required, create and publish an unarchive revision instead, or use a caller with Bypass draft approvals access. A successful response lists any skipped gates in `bypassedGates`.",
  confirmation: ["savedGroup.archive", ...PUBLISH_OVERRIDE_ACTIONS] as const,
  confirmationInHandler: true,
  operationId: "unarchiveSavedGroup",
  tags: ["saved-groups"],
  method: "post" as const,
  path: "/saved-groups/:id/unarchive",
  exampleRequest: { params: { id: "abc123" } },
};

export const deleteSavedGroupValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: idParams,
  responseSchema: z
    .object({
      deletedId: z.string(),
    })
    .strict(),
  summary: "Deletes a single saved group",
  confirmation: ["savedGroup.delete"] as const,
  operationId: "deleteSavedGroup",
  tags: ["saved-groups"],
  method: "delete" as const,
  path: "/saved-groups/:id",
  exampleRequest: { params: { id: "abc123" } },
};

// Features, contextual bandits and interleavings share this shape; named so the
// generated spec does not label one after the other.
const savedGroupReferenceResource = namedSchema(
  "SavedGroupReferenceResource",
  z
    .object({
      id: z.string(),
      name: z.string().optional(),
      project: z.string().optional(),
    })
    .strict(),
);

export const apiSavedGroupReferencesValidator = namedSchema(
  "SavedGroupReferences",
  z
    .object({
      features: z.array(savedGroupReferenceResource),
      experiments: z.array(
        z
          .object({
            id: z.string(),
            name: z.string().optional(),
            project: z.string().optional(),
            projects: z.array(z.string()).optional(),
          })
          .strict(),
      ),
      contextualBandits: z.array(savedGroupReferenceResource),
      interleavings: z.array(savedGroupReferenceResource),
      savedGroups: z.array(
        z
          .object({
            id: z.string(),
            groupName: z.string().optional(),
            projects: z.array(z.string()).optional(),
          })
          .strict(),
      ),
    })
    .strict(),
);

export const getSavedGroupReferencesValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: idParams,
  responseSchema: apiSavedGroupReferencesValidator,
  summary:
    "Get features, experiments, and saved groups that reference this saved group",
  operationId: "getSavedGroupReferences",
  tags: ["saved-groups"],
  method: "get" as const,
  path: "/saved-groups/:id/references",
  exampleRequest: { params: { id: "abc123" } },
};
