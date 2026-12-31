import {
  getAttributeKeysByChange,
  getAttributeProjectMatch,
  getRequireRegisteredAttributesSettings,
  getUnregisteredAttributesError,
  type AttributeParts,
  type AttributeProjectMatch,
} from "shared/util";
import { IDENTIFIER_DATA_TYPES } from "shared/constants";
import { SDKAttribute } from "shared/types/organization";
import { updateOrganization } from "back-end/src/models/OrganizationModel";
import { BadRequestError } from "back-end/src/util/errors";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";

// Attribute names become column identifiers in generated warehouse SQL, and
// neither character has a legitimate use in one.
export function assertValidAttributeName(name: string): void {
  if (/[\\`]/.test(name)) {
    throw new Error("Attribute names cannot contain backslashes or backticks");
  }
}

// Stored attributes that already break this rule must stay editable.
export function assertValidIdentifierDataType(
  attribute: SDKAttribute,
  existing?: SDKAttribute,
): void {
  if (!attribute.hashAttribute) return;
  if (IDENTIFIER_DATA_TYPES.includes(attribute.datatype)) return;
  if (existing?.hashAttribute && existing.datatype === attribute.datatype) {
    return;
  }
  throw new BadRequestError(
    `Attribute "${attribute.property}" can't be an identifier because its data type is ${attribute.datatype}. Identifiers must use one of these data types: ${IDENTIFIER_DATA_TYPES.join(", ")}.`,
  );
}

export async function removeTagInAttribute(
  context: ReqContext,
  tag: string,
): Promise<void> {
  const { org } = context;
  const attributeSchema = org.settings?.attributeSchema || [];

  const hasTag = attributeSchema.some((a) => (a.tags || []).includes(tag));
  if (!hasTag) return;

  const updatedAttributeSchema = attributeSchema.map((attr) => ({
    ...attr,
    tags: (attr.tags || []).filter((t) => t !== tag),
  }));

  await updateOrganization(org.id, {
    settings: {
      ...org.settings,
      attributeSchema: updatedAttributeSchema,
    },
  });
}

// Only a rule's scope is exactly the Projects it reaches; other scopes are permissive unions.
export const ruleAttributeProjectMatch = (
  context: ReqContext | ApiReqContext,
): AttributeProjectMatch => getAttributeProjectMatch(context.org.settings);

// Rejects saves that reference attribute keys not declared (and not archived)
// in the org's attributeSchema. No-op unless the org opts in via
// `settings.requireRegisteredAttributes`. Mirrors the existing saved-group
// "Unknown attributeKey" behavior so feature rules and experiments can't
// silently ship dead targeting due to typos like account_uuid vs accountUUID.
//
// `condition` must be a raw JSON string — this helper does not validate JSON
// shape (that's `validateCondition`'s job); it only scans field names after
// parsing and silently returns if parsing fails.
export function assertRegisteredAttributes(
  context: ReqContext | ApiReqContext,
  parts: AttributeParts,
  label: string,
  existing?: AttributeParts & { scopeProjects?: string[] | null },
  project?: string | string[],
  match: AttributeProjectMatch = "any",
): void {
  const error = getUnregisteredAttributesError({
    label,
    parts,
    existing,
    attributeSchema: context.org.settings?.attributeSchema,
    requireRegisteredAttributes:
      context.org.settings?.requireRegisteredAttributes,
    projects: project ? [project].flat() : null,
    match,
  });
  if (error) throw new BadRequestError(error);
}

export type AttributeScopeLoader = () => Promise<string[] | undefined>;

// Variant for endpoints whose attribute scope requires I/O (revision reads,
// linked-feature sweeps): `loadScope` runs only when the org enforces project
// scoping AND an attribute-bearing field actually changed.
export async function assertRegisteredAttributesScoped(
  context: ReqContext,
  parts: AttributeParts,
  label: string,
  existingParts: AttributeParts | undefined,
  loadScope: AttributeScopeLoader,
  match: AttributeProjectMatch = "any",
): Promise<void> {
  const { isOn, requireProjectScoping } =
    getRequireRegisteredAttributesSettings(
      context.org.settings?.requireRegisteredAttributes,
    );
  if (!isOn) return;
  if (!getAttributeKeysByChange(parts, existingParts).changed.length) return;

  assertRegisteredAttributes(
    context,
    parts,
    label,
    existingParts,
    requireProjectScoping ? await loadScope() : undefined,
    match,
  );
}

// Share one deferred scope across several assertions; loads at most once.
export function lazyAttributeScope(
  load: AttributeScopeLoader,
): AttributeScopeLoader {
  let cached: Promise<string[] | undefined> | undefined;
  return () => (cached ??= load());
}
