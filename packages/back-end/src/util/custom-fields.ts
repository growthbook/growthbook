import isEqual from "lodash/isEqual";
import { CustomField, CustomFieldSection } from "shared/types/custom-fields";
import type { OrganizationInterface } from "shared/types/organization";
import type { CustomFieldModel } from "back-end/src/models/CustomFieldModel";
import { IS_CLOUD } from "back-end/src/util/secrets";
import {
  getBackendFeatureValue,
  getTrustedOrgAttributes,
} from "back-end/src/services/growthbook";

// The flag only gates cloud; self-hosted instances may not reach our CDN.
export function arePhaseCustomFieldsEnabled(
  org: OrganizationInterface,
): boolean {
  return (
    !IS_CLOUD ||
    getBackendFeatureValue(
      "phase-custom-fields",
      false,
      getTrustedOrgAttributes(org),
    )
  );
}

// Some flows create phases without user input, which a required field would block.
export function getPhaseSectionError(
  {
    sections,
    previousSections,
    required,
  }: {
    sections: CustomFieldSection[];
    previousSections: CustomFieldSection[];
    required: boolean;
  },
  phaseFieldsEnabled: boolean,
): string | null {
  if (!sections.includes("phase")) return null;
  if (!previousSections.includes("phase") && !phaseFieldsEnabled) {
    return "Phase custom fields aren't available for this organization.";
  }
  if (required) return "Phase custom fields can't be required.";
  return null;
}

function isEmptyValue(value: unknown, type: CustomField["type"]): boolean {
  if (type === "enum" || type === "multiselect") {
    return parseSelectFieldValues(value, type).length === 0;
  }

  if (value === null || value === undefined) {
    return true;
  }

  return toStringValue(value).trim() === "";
}

function toStringValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

function parseSelectFieldValues(
  value: unknown,
  type: "enum" | "multiselect",
): string[] {
  if (Array.isArray(value)) {
    return value.map((v) => toStringValue(v).trim()).filter(Boolean);
  }

  const strValue = toStringValue(value).trim();
  if (!strValue) return [];

  if (strValue.startsWith("[") && strValue.endsWith("]")) {
    try {
      const parsed = JSON.parse(strValue);
      if (Array.isArray(parsed)) {
        return parsed.map((v) => toStringValue(v).trim()).filter(Boolean);
      }
    } catch {
      // Ignore parse errors and fall through to string parsing.
    }
  }

  if (type === "enum") {
    return [strValue];
  }

  // Parse csv style input into array
  return strValue
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
}

function validateSingleCustomFieldValue(
  customField: CustomField,
  value: unknown,
): void {
  if (customField.required && isEmptyValue(value, customField.type)) {
    throw new Error(`Custom field "${customField.id}" is required.`);
  }

  // Skip type-specific checks for optional empty values
  if (isEmptyValue(value, customField.type)) {
    return;
  }

  if (customField.type === "boolean") {
    const normalizedValue = (
      typeof value === "boolean" ? String(value) : toStringValue(value)
    ).trim();
    if (normalizedValue !== "true" && normalizedValue !== "false") {
      throw new Error(
        `Invalid boolean value for custom field ${customField.id} (${normalizedValue}). Valid values are: true, false`,
      );
    }
  }

  if (customField.type === "multiselect" || customField.type === "enum") {
    const fieldValues = parseSelectFieldValues(value, customField.type);
    if (customField.type === "enum" && fieldValues.length > 1) {
      throw new Error(
        `Invalid enum value for custom field ${customField.id} (${toStringValue(value)}). Only one value is allowed for enum fields.`,
      );
    }
    if (customField.creatable) {
      return;
    }

    const possibleValues = customField.values
      ? customField.values
          .split(",")
          .map((v) => v.trim())
          .filter(Boolean)
      : [];

    fieldValues.forEach((v) => {
      if (!possibleValues.includes(v)) {
        throw new Error(
          `Invalid ${customField.type} value for custom field ${customField.id} (${v}). Valid values are: ${customField.values}`,
        );
      }
    });
  }

  if (customField.type === "date" || customField.type === "datetime") {
    const normalizedValue = toStringValue(value).trim();
    if (isNaN(new Date(normalizedValue).getTime())) {
      throw new Error(
        `Invalid ${customField.type} value for custom field ${customField.id} (${normalizedValue}). Valid values are: ISO 8601 formatted dates.`,
      );
    }
  }

  if (customField.type === "number") {
    const normalizedValue = toStringValue(value).trim();
    const parsedValue = Number(normalizedValue);
    if (!Number.isFinite(parsedValue)) {
      throw new Error(
        `Invalid number value for custom field ${customField.id} (${normalizedValue}).`,
      );
    }
  }

  if (customField.type === "url") {
    const normalizedValue = toStringValue(value).trim();
    try {
      new URL(normalizedValue);
    } catch {
      throw new Error(
        `Invalid url value for custom field ${customField.id} (${normalizedValue}).`,
      );
    }
  }
}

export function validateCustomFieldValues(
  customFields: CustomField[],
  customFieldValues: Record<string, unknown>,
  existingCustomFieldValues?: Record<string, unknown>,
): void {
  // Untouched values are grandfathered in, so stale values (entered before an
  // option was removed, creatable turned off, or a field deleted) don't block
  // saves of unrelated changes
  const isUnchanged = (key: string) =>
    existingCustomFieldValues !== undefined &&
    isEqual(customFieldValues[key], existingCustomFieldValues[key]);

  if (customFields.length === 0) {
    const changedKeys = Object.keys(customFieldValues ?? {}).filter(
      (key) => !isUnchanged(key),
    );
    if (changedKeys.length > 0) {
      throw new Error(`No custom fields are available to be defined.`);
    }

    // No custom fields defined + no fields being passed in = success
    return;
  }

  // Ensure all custom fields being passed in, are valid keys
  const validKeys = new Set(customFields.map((v) => v.id));
  for (const key of Object.keys(customFieldValues)) {
    if (!validKeys.has(key) && !isUnchanged(key)) {
      throw new Error(
        `Invalid custom field: ${key}. This custom field does not exist.`,
      );
    }
  }

  for (const customField of customFields) {
    if (isUnchanged(customField.id)) {
      continue;
    }

    if (!(customField.id in customFieldValues)) {
      if (customField.required) {
        throw new Error(`Custom field "${customField.name}" is required.`);
      }

      // If not required, no need to validate it if it is not being provided
      continue;
    }

    validateSingleCustomFieldValue(
      customField,
      customFieldValues[customField.id],
    );
  }
}

export function shouldValidateCustomFieldsOnUpdate({
  existingCustomFieldValues,
  updatedCustomFieldValues,
}: {
  existingCustomFieldValues?: Record<string, unknown>;
  updatedCustomFieldValues?: Record<string, unknown>;
}): boolean {
  if (updatedCustomFieldValues === undefined) {
    return false;
  }

  return !isEqual(updatedCustomFieldValues, existingCustomFieldValues ?? {});
}

// Helper that fetches the required customfields to validate against
export async function validateCustomFieldsForSection({
  customFieldValues,
  existingCustomFieldValues,
  project,
  section,
  customFieldsModel,
}: {
  customFieldValues: Record<string, unknown> | undefined;
  existingCustomFieldValues?: Record<string, unknown>;
  project: string | undefined;
  section: CustomFieldSection;
  customFieldsModel: CustomFieldModel;
}): Promise<void> {
  const applicableCustomFields =
    (await customFieldsModel.getCustomFieldsBySectionAndProject({
      section,
      project,
    })) ?? [];

  validateCustomFieldValues(
    applicableCustomFields,
    customFieldValues ?? {},
    existingCustomFieldValues,
  );
}

/** Plural variant for entities scoped to several projects, such as attributes. */
export async function validateCustomFieldsForSectionAndProjects({
  customFieldValues,
  projects,
  section,
  customFieldsModel,
}: {
  customFieldValues: Record<string, unknown> | undefined;
  projects: string[] | undefined;
  section: CustomFieldSection;
  customFieldsModel: CustomFieldModel;
}): Promise<void> {
  const applicableCustomFields =
    (await customFieldsModel.getCustomFieldsBySectionAndProjects({
      section,
      projects,
    })) ?? [];

  validateCustomFieldValues(applicableCustomFields, customFieldValues ?? {});
}

export async function validatePhaseCustomFields({
  phases,
  existingPhases,
  project,
  customFieldsModel,
}: {
  phases: { key?: string; customFields?: Record<string, unknown> }[];
  existingPhases: { key?: string; customFields?: Record<string, unknown> }[];
  project: string | undefined;
  customFieldsModel: CustomFieldModel;
}): Promise<void> {
  for (const [i, phase] of phases.entries()) {
    // Phases move when others are added or removed, so match by value, then by key.
    const existingCustomFieldValues = (
      existingPhases.find((p) => isEqual(p.customFields, phase.customFields)) ??
      (phase.key
        ? existingPhases.find((p) => p.key === phase.key)
        : undefined) ??
      existingPhases[i]
    )?.customFields;
    if (
      !shouldValidateCustomFieldsOnUpdate({
        existingCustomFieldValues,
        updatedCustomFieldValues: phase.customFields,
      })
    ) {
      continue;
    }
    await validateCustomFieldsForSection({
      customFieldValues: phase.customFields,
      existingCustomFieldValues,
      project,
      section: "phase",
      customFieldsModel,
    });
  }
}
