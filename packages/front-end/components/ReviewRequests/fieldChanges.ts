import isEqual from "lodash/isEqual";
import startCase from "lodash/startCase";

export function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

// No value: absent, null, "", or an empty list or object.
export function isBlank(v: unknown): boolean {
  if (v === undefined || v === null || v === "") return true;
  if (Array.isArray(v)) return v.length === 0;
  return isRecord(v) && Object.keys(v).length === 0;
}

// A change that brings a setting in from nothing, or takes it away entirely.
export function presenceTone(
  before: unknown,
  after: unknown,
): "new" | "removed" | undefined {
  if (isBlank(before) && !isBlank(after)) return "new";
  if (!isBlank(before) && isBlank(after)) return "removed";
  return undefined;
}

// As the server compares a field: a Date and its ISO string alike, null as absent.
function plain(v: unknown): unknown {
  return v === undefined || v === null ? null : JSON.parse(JSON.stringify(v));
}

// The keys of two objects whose values differ. "loose" also takes a blank
// value as absent; "strict" is the server's own rule.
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

// Keys that one row of the Feature Flag panel shows together.
const METADATA_ROW: Record<string, string> = {
  targetingAllProjects: "targetingProjects",
  baseConfig: "valueType",
};

// The panel's order; any other key follows.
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

// The rows a Feature Flag metadata change needs, in the panel's order. Each
// changed custom field is its own row. A blank value that became absent counts
// only when nothing else changed, so the card is never empty.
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

// Card titles as each entity's own page labels these fields.
const FIELD_TITLES: Record<string, string> = {
  groupName: "Name",
  currentUploadVersion: "Upload Version",
  metadata: "General",
  environmentsEnabled: "Environments",
};

export function fieldTitle(field: string): string {
  return FIELD_TITLES[field] ?? startCase(field);
}
