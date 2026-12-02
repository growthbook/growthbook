import isEqual from "lodash/isEqual";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function differingPaths(values: unknown[]): string[][] {
  if (values.length < 2 || values.every((v) => isEqual(v, values[0]))) {
    return [];
  }
  const under = (key: string, children: unknown[]) =>
    differingPaths(children).map((path) => [key, ...path]);
  if (values.every(isPlainObject)) {
    return [...new Set(values.flatMap((v) => Object.keys(v)))].flatMap((key) =>
      under(
        key,
        values.map((v) => v[key]),
      ),
    );
  }
  if (
    values.every((v): v is unknown[] => Array.isArray(v)) &&
    values.every((v) => v.length === values[0].length)
  ) {
    return values[0].flatMap((_, i) =>
      under(
        String(i),
        values.map((v) => v[i]),
      ),
    );
  }
  return [[]];
}

// The paths where JSON values differ, followed as deep as the values share a
// shape: into objects, and into arrays of one length. Where they don't, or one
// lacks the value, the path stops there. Empty when they're all equal, or
// nested too deep to walk.
export function getDifferingPaths(values: unknown[]): string[][] {
  try {
    return differingPaths(values);
  } catch {
    return [];
  }
}

// The keys a sparse patch sets to what its default already has. They change
// nothing now, but hold the value against a change to the default.
export function getRestatedKeys(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): string[][] {
  return Object.keys(patch)
    .filter((k) => k in base && isEqual(patch[k], base[k]))
    .map((k) => [k]);
}
