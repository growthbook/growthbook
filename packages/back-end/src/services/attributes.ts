import {
  categorizeUnregisteredAttributes,
  extractConditionAttributeKeys,
  formatUnregisteredAttributesError,
  getAttributeProjectMatch,
  getRequireRegisteredAttributesSettings,
  type AttributeProjectMatch,
} from "shared/util";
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

// Rejects saves that reference attribute keys not declared (and not archived)
// in the org's attributeSchema. No-op unless the org opts in via
// `settings.requireRegisteredAttributes`. Mirrors the existing saved-group
// "Unknown attributeKey" behavior so feature rules and experiments can't
// silently ship dead targeting due to typos like account_uuid vs accountUUID.
//
// `condition` must be a raw JSON string — this helper does not validate JSON
// shape (that's `validateCondition`'s job); it only scans field names after
// parsing and silently returns if parsing fails.
type AttributeParts = {
  hashAttribute?: string | null;
  fallbackAttribute?: string | null;
  condition?: string | null;
};

// When `existingParts` is provided, only validates fields that actually
// changed — so pre-existing violations don't block unrelated edits.
// When `project` is provided, attributes scoped to other projects are
// treated as unregistered (matches the frontend dropdown filtering).
function getChangedAttributeKeys(
  parts: AttributeParts,
  existingParts?: AttributeParts,
): string[] {
  const keys: string[] = [];

  const changed = (field: keyof AttributeParts): boolean =>
    !!parts[field] && (!existingParts || parts[field] !== existingParts[field]);

  if (changed("hashAttribute")) keys.push(parts.hashAttribute!);
  if (changed("fallbackAttribute")) keys.push(parts.fallbackAttribute!);

  if (changed("condition") && parts.condition !== "{}") {
    try {
      const parsed = JSON.parse(parts.condition!);
      keys.push(...extractConditionAttributeKeys(parsed));
    } catch {
      // Unparseable condition — `validateCondition` elsewhere will surface
      // the JSON error. Don't double-throw here.
    }
  }

  return keys;
}

// Only a rule's scope is exactly the Projects it reaches; other scopes are permissive unions.
export const ruleAttributeProjectMatch = (
  context: ReqContext | ApiReqContext,
): AttributeProjectMatch => getAttributeProjectMatch(context.org.settings);

export function assertRegisteredAttributes(
  context: ReqContext | ApiReqContext,
  parts: AttributeParts,
  label: string,
  existingParts?: AttributeParts,
  project?: string | string[],
  match: AttributeProjectMatch = "any",
): void {
  const { isOn, requireProjectScoping } =
    getRequireRegisteredAttributesSettings(
      context.org.settings?.requireRegisteredAttributes,
    );
  if (!isOn) return;

  const attributeSchema = context.org.settings?.attributeSchema || [];
  const keys = getChangedAttributeKeys(parts, existingParts);
  if (!keys.length) return;

  // Pass `project` to the categorizer only when the org has opted into the
  // stricter project-scope check; otherwise out-of-project attributes are
  // bucketed as "registered" and pass.
  const { unknown, outOfProject } = categorizeUnregisteredAttributes(
    keys,
    attributeSchema,
    requireProjectScoping ? project : undefined,
    match,
  );
  if (!unknown.length && !outOfProject.length) return;

  throw new BadRequestError(
    formatUnregisteredAttributesError(label, { unknown, outOfProject }, match),
  );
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
  if (!getChangedAttributeKeys(parts, existingParts).length) return;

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
