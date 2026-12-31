import isEqual from "lodash/isEqual";
import startCase from "lodash/startCase";

export function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

export function isBlank(v: unknown): boolean {
  if (v === undefined || v === null || v === "") return true;
  if (Array.isArray(v)) return v.length === 0;
  return isRecord(v) && Object.keys(v).length === 0;
}

export function isStructured(v: unknown): boolean {
  return (
    isRecord(v) ||
    (Array.isArray(v) && v.some((x) => typeof x === "object" && x !== null))
  );
}

export const looksLikeJson = (s: string) => /^\s*[[{]/.test(s);

export function isJsonText(v: unknown): v is string {
  if (typeof v !== "string" || !looksLikeJson(v)) return false;
  try {
    JSON.parse(v);
    return true;
  } catch {
    return false;
  }
}

export function presenceTone(
  before: unknown,
  after: unknown,
): "new" | "removed" | undefined {
  if (isBlank(before) && !isBlank(after)) return "new";
  if (!isBlank(before) && isBlank(after)) return "removed";
  return undefined;
}

// As the server compares: a Date equals its ISO string, null equals absent.
function plain(v: unknown): unknown {
  return v === undefined || v === null ? null : JSON.parse(JSON.stringify(v));
}

// "strict" is the server's own rule; "loose" also takes a blank value as absent.
export function changedKeys(
  before: unknown,
  after: unknown,
  mode: "loose" | "strict" = "loose",
): string[] {
  const a = isRecord(before) ? before : {};
  const b = isRecord(after) ? after : {};
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
    (k) =>
      !(
        (mode === "loose" && isBlank(a[k]) && isBlank(b[k])) ||
        isEqual(plain(a[k]), plain(b[k]))
      ),
  );
}

const METADATA_ROW: Record<string, string> = {
  targetingAllProjects: "targetingProjects",
  baseConfig: "valueType",
};

const METADATA_ORDER = [
  "description",
  "owner",
  "project",
  "targetingProjects",
  "valueType",
  "tags",
  "jsonSchema",
  "customFields",
];

export const CUSTOM_FIELD_ROW = "customFields.";

// Falls back to strict when only blanks changed, so the card is never empty.
export function metadataRows(before: unknown, after: unknown): string[] {
  const loose = changedKeys(before, after, "loose");
  const mode = loose.length ? "loose" : "strict";
  const keys = loose.length ? loose : changedKeys(before, after, "strict");
  const rank = (k: string) => {
    const i = METADATA_ORDER.indexOf(
      k.startsWith(CUSTOM_FIELD_ROW) ? "customFields" : k,
    );
    return i < 0 ? METADATA_ORDER.length : i;
  };
  const rows = keys.flatMap((k) => {
    if (k !== "customFields") return [METADATA_ROW[k] ?? k];
    const custom = (side: unknown) =>
      isRecord(side) ? side.customFields : undefined;
    const ids = changedKeys(custom(before), custom(after), mode);
    return ids.length ? ids.map((id) => CUSTOM_FIELD_ROW + id) : [k];
  });
  return [...new Set(rows)].sort((x, y) => rank(x) - rank(y));
}

const FIELD_TITLES: Record<string, string> = {
  groupName: "Name",
  currentUploadVersion: "Upload Version",
  metadata: "General",
  environmentsEnabled: "Environments",
};

export function fieldTitle(field: string): string {
  return FIELD_TITLES[field] ?? startCase(field);
}
