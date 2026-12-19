import type { AceCompletion } from "@/components/Forms/CodeTextArea";

const MAX_DEPTH = 5;
const ARRAY_ITEMS_READ = 10;
const PLACES_SHOWN = 2;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

function typeOf(value: unknown): string {
  if (Array.isArray(value)) return "array";
  return value === null ? "null" : typeof value;
}

// Each argument's fields, read from its test value: listed under the path they
// sit at (`feature.rules[]`), and once more by key alone for a variable the
// editor can't trace back to an argument, such as a loop's `rule`.
export function hookFieldCompletions(
  testValues: Record<string, string>,
  globals: string[] = [],
): AceCompletion[] {
  const typeByPath = new Map<string, Map<string, string>>();
  const placesByKey = new Map<string, string[]>();
  const walk = (value: unknown, path: string, depth: number) => {
    if (Array.isArray(value)) {
      value
        .slice(0, ARRAY_ITEMS_READ)
        .forEach((item) => walk(item, `${path}[]`, depth));
      return;
    }
    if (!value || typeof value !== "object" || depth >= MAX_DEPTH) return;
    for (const [key, child] of Object.entries(value)) {
      if (IDENTIFIER.test(key)) {
        const fields = typeByPath.get(path) ?? new Map<string, string>();
        if (!fields.has(key)) fields.set(key, typeOf(child));
        typeByPath.set(path, fields);
        const places = placesByKey.get(key) ?? [];
        if (!places.includes(path)) places.push(path);
        placesByKey.set(key, places);
      }
      walk(child, `${path}.${key}`, depth + 1);
    }
  };

  const args = Object.keys(testValues);
  for (const arg of args) {
    try {
      walk(JSON.parse(testValues[arg]), arg, 0);
    } catch {
      // A value being edited may not parse; its fields are left out until it does.
    }
  }

  const named = (name: string, meta: string, parent?: string) => ({
    caption: name,
    value: name,
    meta,
    score: 500,
    parent,
  });
  return [
    ...args.map((arg) => named(arg, "argument", "")),
    ...globals.map((name) => named(name, "function", "")),
    ...[...typeByPath].flatMap(([path, fields]) =>
      [...fields].map(([key, type]) => named(key, type, path)),
    ),
    ...[...placesByKey].map(([key, places]) =>
      named(
        key,
        places.slice(0, PLACES_SHOWN).join(", ") +
          (places.length > PLACES_SHOWN ? ", …" : ""),
      ),
    ),
  ];
}
