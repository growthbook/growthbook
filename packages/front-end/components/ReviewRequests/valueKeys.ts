import {
  getConfigBackingKey,
  getConfigBackingPatch,
  parsePlainJSONObject,
} from "shared/util";

// One setting of a JSON value: its JSON Pointer, its name, and its value.
export type ValueKey = { path: string; label: string; value: unknown };

// A JSON object value as the settings it sets. A config-backed value is its
// config and the settings it overrides. Null for any other value.
export type ValueKeys = { configKey: string | null; keys: ValueKey[] };

const escapePointer = (key: string) =>
  key.replace(/~/g, "~0").replace(/\//g, "~1");

// `baseConfigKey` is the feature's config: as on the rule card, a value is
// config-backed only when the feature is, and only when it's an object.
export function valueKeys(
  value: string,
  baseConfigKey: string | null,
): ValueKeys | null {
  const configKey =
    baseConfigKey !== null &&
    (value.trim() === "" || parsePlainJSONObject(value) !== null)
      ? (getConfigBackingKey(value) ?? baseConfigKey)
      : null;
  const own = configKey
    ? (parsePlainJSONObject(getConfigBackingPatch(value)) ?? {})
    : parsePlainJSONObject(value);
  if (!own) return null;
  const keys = Object.entries(own)
    .filter(([k]) => !configKey || !k.startsWith("$"))
    .map(([k, v]) => ({ path: `/${escapePointer(k)}`, label: k, value: v }));
  return { configKey, keys };
}

export type KeyChange = {
  path: string;
  label: string;
  before: unknown;
  after: unknown;
  status: "new" | "removed" | "changed";
};

// The settings that differ between two values, in the after value's order,
// then what was removed.
export function keyChanges(before: ValueKeys, after: ValueKeys): KeyChange[] {
  const was = new Map(before.keys.map((k) => [k.path, k.value]));
  const is = new Set(after.keys.map((k) => k.path));
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  return [
    ...after.keys.flatMap(({ path, label, value }): KeyChange[] => {
      if (!was.has(path)) {
        return [
          { path, label, before: undefined, after: value, status: "new" },
        ];
      }
      const prev = was.get(path);
      return same(prev, value)
        ? []
        : [{ path, label, before: prev, after: value, status: "changed" }];
    }),
    ...before.keys
      .filter((k) => !is.has(k.path))
      .map(
        ({ path, label, value }): KeyChange => ({
          path,
          label,
          before: value,
          after: undefined,
          status: "removed",
        }),
      ),
  ];
}
