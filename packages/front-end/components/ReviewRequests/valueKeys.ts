import {
  getConfigBackingKey,
  getConfigBackingPatch,
  parsePlainJSONObject,
} from "shared/util";
import { CONSTANT_EXTENDS_KEY } from "shared/constants";
import type { FeatureValueType } from "shared/types/feature";
import { escapePointer } from "./diffAnchors";

type ValueKey = { path: string; label: string; value: unknown };

type ValueKeys = { configKey: string | null; keys: ValueKey[] };

// As on the rule card, a value is config-backed only when its feature is.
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
  // The backing Config is shown apart; the Constants layered on it are settings.
  const keys = Object.entries(own)
    .filter(
      ([k]) => !configKey || !k.startsWith("$") || k === CONSTANT_EXTENDS_KEY,
    )
    .map(([k, v]) => ({ path: `/${escapePointer(k)}`, label: k, value: v }));
  return { configKey, keys };
}

export function comparableKeys({
  value,
  prev,
  baseConfigKey,
  valueType,
}: {
  value: string;
  prev: string | undefined;
  baseConfigKey: string | null;
  valueType: FeatureValueType;
}): { keys: ValueKeys; prevKeys: ValueKeys | null } | null {
  if (valueType !== "json") return null;
  const keys = valueKeys(value, baseConfigKey);
  const prevKeys = prev === undefined ? null : valueKeys(prev, baseConfigKey);
  if (!keys || (prev !== undefined && !prevKeys)) return null;
  return { keys, prevKeys };
}

export type KeyChange = {
  path: string;
  label: string;
  before: unknown;
  after: unknown;
  status: "new" | "removed" | "changed";
};

export const sameJson = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

export function keyChanges(before: ValueKeys, after: ValueKeys): KeyChange[] {
  const was = new Map(before.keys.map((k) => [k.path, k.value]));
  const is = new Set(after.keys.map((k) => k.path));
  return [
    ...after.keys.flatMap(({ path, label, value }): KeyChange[] => {
      if (!was.has(path)) {
        return [
          { path, label, before: undefined, after: value, status: "new" },
        ];
      }
      const prev = was.get(path);
      return sameJson(prev, value)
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
