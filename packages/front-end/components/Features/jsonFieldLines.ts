import stringify from "json-stringify-pretty-compact";

const MAX_LINE = 80;

// Spaces inside a one-line object's braces, `{ "a": 1 }`, as written by hand.
function padInlineBraces(json: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
    } else if (c === "}" && !/[\s{]/.test(json[i - 1] ?? "")) {
      out += " ";
    }
    out += c;
    if (!inString && c === "{" && !/[\s}]/.test(json[i + 1] ?? "")) {
      out += " ";
    }
  }
  return out;
}

function compact(value: unknown, maxLength: number): string {
  // Two characters short, for the padding.
  return padInlineBraces(stringify(value, { maxLength: maxLength - 2 }));
}

// A JSON value as people read it: what fits on a line stays on one ("{ "a": 1 }",
// "["a", "b"]"), anything longer breaks. With `keysOnOwnLines`, an object's
// top-level keys each start a line, so a highlight can mark one key's lines
// without catching its neighbors'; what's inside them still compacts.
export function formatJsonValue(
  value: unknown,
  { keysOnOwnLines = false }: { keysOnOwnLines?: boolean } = {},
): string {
  if (
    !keysOnOwnLines ||
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length === 0
  ) {
    return compact(value, MAX_LINE);
  }
  const entries = Object.entries(value).map(([key, v]) => {
    const prefix = `  ${JSON.stringify(key)}: `;
    const formatted = compact(v, Math.max(MAX_LINE - prefix.length, 2));
    return prefix + formatted.split("\n").join("\n  ");
  });
  return `{\n${entries.join(",\n")}\n}`;
}

type JsonEntry = {
  path: string[];
  line: number;
  endLine: number;
  // Where it starts in the text.
  offset: number;
};

// Every object member and array item in a JSON text, in the order written, with
// its path and the 1-based lines it starts (its key's, for a member) and ends
// on. Empty when the text isn't valid JSON, or is nested too deep to walk.
function listJsonEntries(json: string): JsonEntry[] {
  try {
    JSON.parse(json);
  } catch {
    return [];
  }
  const entries: JsonEntry[] = [];
  let i = 0;
  let line = 1;
  const skipSpace = () => {
    while (i < json.length && /\s/.test(json[i])) {
      if (json[i] === "\n") line++;
      i++;
    }
  };
  const readString = (): string => {
    const start = i++;
    while (json[i] !== '"') i += json[i] === "\\" ? 2 : 1;
    return JSON.parse(json.slice(start, ++i));
  };
  const walk = (path: string[]) => {
    skipSpace();
    const open = json[i];
    if (open === '"') {
      readString();
      return;
    }
    if (open !== "{" && open !== "[") {
      while (i < json.length && !/[\s,\]}]/.test(json[i])) i++;
      return;
    }
    i++;
    for (let index = 0; ; index++) {
      skipSpace();
      if (json[i] === "}" || json[i] === "]") break;
      const at = line;
      const offset = i;
      let name = String(index);
      if (open === "{") {
        name = readString();
        skipSpace();
        i++;
      }
      const entry = { path: [...path, name], line: at, endLine: at, offset };
      entries.push(entry);
      walk(entry.path);
      entry.endLine = line;
      skipSpace();
      if (json[i] === ",") i++;
    }
    i++;
  };
  skipSpace();
  const root = { path: [], line, endLine: line, offset: i };
  entries.push(root);
  try {
    walk([]);
  } catch {
    return [];
  }
  root.endLine = line;
  return entries;
}

// Finds the 1-based line of the value at a path in a JSON text: its key's line
// for an object member, its first line for an array item. A path that runs out
// lands on the deepest part that exists. Null when the text isn't valid JSON.
// The text is read once, however many paths are asked for.
export function jsonPathLineFinder(
  json: string,
): (path: string[]) => number | null {
  const lines = new Map(
    listJsonEntries(json).map((entry) => [
      JSON.stringify(entry.path),
      entry.line,
    ]),
  );
  return (path) => {
    if (!lines.size) return null;
    for (let depth = path.length; depth >= 0; depth--) {
      const line = lines.get(JSON.stringify(path.slice(0, depth)));
      if (line !== undefined) return line;
    }
    return null;
  };
}

export function getJsonPathLine(json: string, path: string[]): number | null {
  return jsonPathLineFinder(json)(path);
}

// The path of the value at a 1-based line of a JSON text, and a column in it
// (the line's end, without one): the last member or item to start at or before
// there. Null when the text isn't valid JSON.
export function getJsonLinePath(
  json: string,
  line: number,
  column = Infinity,
): string[] | null {
  const entries = listJsonEntries(json);
  if (!entries.length) return null;
  const lines = json.split("\n");
  const row = Math.min(Math.max(line, 1), lines.length) - 1;
  const offset =
    lines.slice(0, row).reduce((sum, l) => sum + l.length + 1, 0) +
    Math.min(column, lines[row].length);
  let found = entries[0].path;
  for (const entry of entries) {
    if (entry.offset > offset) break;
    found = entry.path;
  }
  return found;
}

// 1-based lines of the values at `paths` in a JSON text, each from its first
// line to its last. Empty when the text isn't valid JSON.
export function getJsonPathsLines(json: string, paths: string[][]): number[] {
  if (!paths.length) return [];
  const wanted = new Set(paths.map((path) => JSON.stringify(path)));
  const lines = new Set<number>();
  for (const entry of listJsonEntries(json)) {
    if (!wanted.has(JSON.stringify(entry.path))) continue;
    for (let l = entry.line; l <= entry.endLine; l++) lines.add(l);
  }
  return [...lines].sort((a, b) => a - b);
}
