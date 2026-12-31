import { z } from "zod";

import { IDENTIFIER_DATA_TYPES } from "../constants";
import { namedSchema } from "./openapi-helpers";
import { booleanQueryField } from "./shared";
import {
  ATTRIBUTE_PROPERTY_DESCRIPTION,
  MARKDOWN_DESCRIPTION,
  PROJECTS_DESCRIPTION,
  TAGS_DESCRIPTION,
} from "./api-field-descriptions";

const enumFieldDescription =
  "Comma-separated list of allowed values. Required for the 'enum' datatype. " +
  "For array datatypes (string[], number[], secureString[]) it optionally " +
  "restricts the list to these values. Ignored for all other datatypes.";

const hashAttributeFieldDescription =
  "Whether the attribute is an identifier, which can be hashed to assign users. " +
  `Only these datatypes can be identifiers: ${IDENTIFIER_DATA_TYPES.join(", ")}.`;

// Corresponds to schemas/Attribute.yaml
export const apiAttributeValidator = namedSchema(
  "Attribute",
  z
    .object({
      property: z.string(),
      datatype: z.enum([
        "boolean",
        "string",
        "number",
        "secureString",
        "enum",
        "string[]",
        "number[]",
        "secureString[]",
      ]),
      description: z.string().optional(),
      hashAttribute: z.boolean().optional(),
      archived: z.boolean().optional(),
      enum: z.string().describe(enumFieldDescription).optional(),
      format: z.enum(["", "version", "date", "isoCountryCode"]).optional(),
      projects: z.array(z.string()).optional(),
      tags: z.array(z.string()).optional(),
      customFields: z.record(z.string(), z.string()).optional(),
    })
    .strict(),
);

// Corresponds to postAttribute path requestBody
const postAttributeBody = z
  .object({
    property: z.string().describe(ATTRIBUTE_PROPERTY_DESCRIPTION),
    datatype: z
      .enum([
        "boolean",
        "string",
        "number",
        "secureString",
        "enum",
        "string[]",
        "number[]",
        "secureString[]",
      ])
      .describe("The attribute datatype"),
    description: z.string().describe(MARKDOWN_DESCRIPTION).optional(),
    archived: z.boolean().describe("The attribute is archived").optional(),
    hashAttribute: z
      .boolean()
      .describe(hashAttributeFieldDescription)
      .optional(),
    enum: z.string().describe(enumFieldDescription).optional(),
    format: z
      .enum(["", "version", "date", "isoCountryCode"])
      .describe("The attribute's format")
      .optional(),
    projects: z.array(z.string()).describe(PROJECTS_DESCRIPTION).optional(),
    tags: z.array(z.string()).describe(TAGS_DESCRIPTION).optional(),
    customFields: z
      .record(z.string(), z.string())
      .describe(
        "Values for the organization's attribute custom fields, keyed by field id",
      )
      .optional(),
  })
  .strict();

// Corresponds to putAttribute path requestBody
const putAttributeBody = z
  .object({
    datatype: z
      .enum([
        "boolean",
        "string",
        "number",
        "secureString",
        "enum",
        "string[]",
        "number[]",
        "secureString[]",
      ])
      .describe("The attribute datatype")
      .optional(),
    description: z.string().describe(MARKDOWN_DESCRIPTION).optional(),
    archived: z.boolean().describe("The attribute is archived").optional(),
    hashAttribute: z
      .boolean()
      .describe(hashAttributeFieldDescription)
      .optional(),
    enum: z.string().describe(enumFieldDescription).optional(),
    format: z
      .enum(["", "version", "date", "isoCountryCode"])
      .describe("The attribute's format")
      .optional(),
    projects: z.array(z.string()).describe(PROJECTS_DESCRIPTION).optional(),
    tags: z.array(z.string()).describe(TAGS_DESCRIPTION).optional(),
    customFields: z
      .record(z.string(), z.string())
      .describe(
        "Values for the organization's attribute custom fields, keyed by field id",
      )
      .optional(),
  })
  .strict();

const propertyParams = z
  .object({
    property: z.string().describe("The attribute property"),
  })
  .strict();

export const listAttributesValidator = {
  bodySchema: z.never(),
  querySchema: z
    .object({
      projectId: z
        .string()
        .optional()
        .describe(
          "Filter to attributes available in this project — includes org-wide attributes (no project restriction) and attributes explicitly scoped to this project.",
        ),
      includeArchived: booleanQueryField.describe(
        "Whether to include archived attributes. Defaults to `false`.",
      ),
    })
    .strict(),
  paramsSchema: z.never(),
  responseSchema: z
    .object({
      attributes: z.array(apiAttributeValidator),
    })
    .strict(),
  summary: "Get the organization's attributes",
  operationId: "listAttributes",
  tags: ["attributes"],
  method: "get" as const,
  path: "/attributes",
};

export const postAttributeValidator = {
  bodySchema: postAttributeBody,
  querySchema: z.never(),
  paramsSchema: z.never(),
  responseSchema: z
    .object({
      attribute: apiAttributeValidator,
    })
    .strict(),
  summary: "Create a new attribute",
  confirmation: ["attribute.create"] as const,
  operationId: "postAttribute",
  tags: ["attributes"],
  method: "post" as const,
  path: "/attributes",
  exampleRequest: {
    body: {
      property: "foo",
      datatype: "boolean",
      description: "My new attribute",
    },
  } as const,
};

export const putAttributeValidator = {
  bodySchema: putAttributeBody,
  querySchema: z.never(),
  paramsSchema: propertyParams,
  responseSchema: z
    .object({
      attribute: apiAttributeValidator,
    })
    .strict(),
  summary: "Update an attribute",
  confirmation: ["attribute.edit"] as const,
  operationId: "putAttribute",
  tags: ["attributes"],
  method: "put" as const,
  path: "/attributes/:property",
  exampleRequest: {
    params: { property: "abc123" },
    body: { description: "My updated attribute" },
  } as const,
};

export const deleteAttributeValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: propertyParams,
  responseSchema: z
    .object({
      deletedProperty: z.string(),
    })
    .strict(),
  summary: "Deletes a single attribute",
  confirmation: ["attribute.delete"] as const,
  operationId: "deleteAttribute",
  tags: ["attributes"],
  method: "delete" as const,
  path: "/attributes/:property",
  exampleRequest: { params: { property: "abc123" } },
};
