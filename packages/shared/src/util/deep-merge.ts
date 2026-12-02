import isEqual from "lodash/isEqual";
import { CONSTANT_EXTENDS_KEY } from "../constants";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// Config/constant values come from JSON.parse, where `__proto__` etc. are real
// own keys. Never assign them during a merge — `out["__proto__"] = …` would set
// the prototype rather than a data key.
export function isUnsafeMergeKey(k: string): boolean {
  return k === "__proto__" || k === "constructor" || k === "prototype";
}

// Merged key by key, where both sides are. Anything else replaces wholesale.
function isMergeable(v: unknown): v is Record<string, unknown> {
  return isPlainObject(v) && !(CONSTANT_EXTENDS_KEY in v);
}

// Deep-merge `patch` onto `base` for config/constant value resolution. This is
// the "targeted patching" behavior: a descendant (or rule override) restates
// only the leaves it changes.
//
// Rules:
// - Plain objects merge recursively, key by key.
// - Arrays and scalars replace wholesale — arrays are atomic (no element merge).
// - `null` is a value and replaces; it never deletes a key (unlike RFC 7386).
// - A `$extends`-bearing object on either side is a composed chunk and is
//   applied wholesale: the merge never reaches into a `$extends` subtree, so
//   "compose this saved chunk" stays predictable and constants are always
//   applied whole.
export function deepMergePatch(
  base: unknown,
  patch: Record<string, unknown>,
): Record<string, unknown>;
export function deepMergePatch(base: unknown, patch: unknown): unknown;
export function deepMergePatch(base: unknown, patch: unknown): unknown {
  if (!isMergeable(base) || !isMergeable(patch)) return patch;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (isUnsafeMergeKey(k)) continue;
    out[k] = deepMergePatch(base[k], v);
  }
  return out;
}

// The inverse of deepMergePatch: the smallest patch that merges onto `base` to
// give `value`. A merge can't drop a key, so the keys of `base` that `value`
// leaves out are returned as `removed` paths instead, and stay in the result.
// What `pinned`, an earlier patch, already set stays set, even where it only
// restates `base`: the base it pins against can change.
export function diffMergePatch(
  base: unknown,
  value: Record<string, unknown>,
  pinned?: unknown,
): { patch: Record<string, unknown>; removed: string[][] };
export function diffMergePatch(
  base: unknown,
  value: unknown,
  pinned?: unknown,
): { patch: unknown; removed: string[][] };
export function diffMergePatch(
  base: unknown,
  value: unknown,
  pinned?: unknown,
): { patch: unknown; removed: string[][] } {
  if (!isMergeable(base) || !isMergeable(value)) {
    return { patch: value, removed: [] };
  }
  const pins = isPlainObject(pinned) ? pinned : {};
  const patch: Record<string, unknown> = {};
  const removed: string[][] = Object.keys(base)
    .filter((k) => !(k in value) && !isUnsafeMergeKey(k))
    .map((k) => [k]);
  for (const [k, v] of Object.entries(value)) {
    if (isUnsafeMergeKey(k)) continue;
    const isPinned = Object.prototype.hasOwnProperty.call(pins, k);
    if (k in base && isEqual(base[k], v) && !isPinned) continue;
    // A pin that wasn't an object replaced the key whole, and still does.
    const pinnedWhole = isPinned && !isPlainObject(pins[k]);
    if (
      !(k in base) ||
      !isMergeable(base[k]) ||
      !isMergeable(v) ||
      pinnedWhole
    ) {
      patch[k] = v;
      continue;
    }
    const child = diffMergePatch(base[k], v, pins[k]);
    removed.push(...child.removed.map((path) => [k, ...path]));
    if (Object.keys(child.patch).length || isPlainObject(pins[k])) {
      patch[k] = child.patch;
    }
  }
  return { patch, removed };
}

// The paths where `patch` sets what `base` already has. They change nothing
// now, but pin the value against a change to the base.
export function getRestatedPaths(base: unknown, patch: unknown): string[][] {
  if (!isMergeable(base) || !isMergeable(patch)) return [];
  return Object.entries(patch).flatMap(([k, v]) => {
    if (isUnsafeMergeKey(k) || !(k in base)) return [];
    if (isEqual(base[k], v)) return [[k]];
    return getRestatedPaths(base[k], v).map((path) => [k, ...path]);
  });
}
