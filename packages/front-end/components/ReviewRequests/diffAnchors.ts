import type { ReviewAnchor } from "shared/validators";

// Comments on the raw diff's lines use the same anchors as the change cards,
// so a comment made in either view shows in both, at about the same place.
// Comments from the old diff's line references (a diff-ref block in their
// text) carry no anchor; we're not trying to place those precisely.

export type Side = "L" | "R";

// What a raw-diff section shows, as comments anchor to it.
export type DiffSectionScope =
  // A Feature Flag rule: comments are on the rule or one of its settings.
  | { kind: "rule"; ruleId: string; env: string }
  // A field: comments are on a JSON Pointer into it.
  | { kind: "path"; field: string }
  // Items added to or removed from a list field: no line maps to a path.
  | { kind: "list"; field: string };

// Where a comment shows on a line: what it's about, and the tag the cards'
// lookup finds it by (none for a rule as a whole, found by its section).
export type LineSpot = { anchor: ReviewAnchor; target: string | null };

const escapePointer = (key: string) =>
  key.replace(/~/g, "~0").replace(/\//g, "~1");
const unescapePointer = (key: string) =>
  key.replace(/~1/g, "/").replace(/~0/g, "~");

const KEY_LINE = /^("(?:[^"\\]|\\.)*"): ?(.*)$/;

// The JSON Pointer each line of JSON.stringify(value, null, 2) is about, from
// line 1. A container's closing line is the container's.
export function jsonLinePaths(text: string): string[] {
  if (!text) return [];
  const stack: { path: string; array: boolean; index: number }[] = [];
  return text.split("\n").map((raw) => {
    const line = raw.trim();
    if (/^[}\]]/.test(line)) return stack.pop()?.path ?? "";
    const top = stack[stack.length - 1];
    let path = "";
    let rest = line;
    if (top?.array) {
      path = `${top.path}/${top.index++}`;
    } else if (top) {
      const m = KEY_LINE.exec(line);
      if (m) {
        path = `${top.path}/${escapePointer(JSON.parse(m[1]) as string)}`;
        rest = m[2];
      } else {
        path = top.path;
      }
    }
    if (rest === "{" || rest === "[") {
      stack.push({ path, array: rest === "[", index: 0 });
    }
    return path;
  });
}

// A Feature Flag field's own path.
export const fieldPath = (field: string) => `/${escapePointer(field)}`;

export function pathSegments(path: string): string[] {
  return path.split("/").slice(1).map(unescapePointer);
}

// "/a/b/c", then "/a/b", then "/a".
export function pathAncestors(path: string): string[] {
  const parts = path.split("/").slice(1);
  return parts.map((_, i) => `/${parts.slice(0, parts.length - i).join("/")}`);
}

export function pathWithin(path: string, ancestor: string): boolean {
  return path === ancestor || path.startsWith(`${ancestor}/`);
}

// Whether a comment on `anchor` belongs to the spot: the same spot, or a
// path inside it (a Feature Flag field holds the paths in it, and a rule's
// setting the settings nested in it).
export function anchorCovers(
  spot: ReviewAnchor,
  anchor: ReviewAnchor,
): boolean {
  switch (spot.type) {
    case "rule":
      return (
        anchor.type === "rule" &&
        anchor.ruleId === spot.ruleId &&
        (spot.field
          ? !!anchor.field && pathWithin(`/${anchor.field}`, `/${spot.field}`)
          : !anchor.field)
      );
    case "field":
      return anchor.type === "field"
        ? anchor.field === spot.field
        : anchor.type === "path" &&
            pathWithin(anchor.path, fieldPath(spot.field));
    case "path":
      return anchor.type === "path"
        ? pathWithin(anchor.path, spot.path)
        : anchor.type === "field" && fieldPath(anchor.field) === spot.path;
    case "comment":
      return false;
  }
}

// A rule's setting: the line's path in the rule, e.g. "variations/0/value".
function ruleField(linePath: string): string | null {
  const key = pathSegments(linePath)[0];
  return key && key !== "id" ? linePath.slice(1) : null;
}

// A rule's setting, then each one it's nested in, as rule anchor fields.
export function ruleFieldAncestors(field: string): string[] {
  return pathAncestors(`/${field}`).map((p) => p.slice(1));
}

// What a comment written on a line is about.
export function lineAnchor(
  scope: DiffSectionScope,
  linePath: string,
): ReviewAnchor {
  switch (scope.kind) {
    case "rule": {
      const field = ruleField(linePath);
      const rule = {
        type: "rule",
        env: scope.env,
        ruleId: scope.ruleId,
      } as const;
      return field ? { ...rule, field } : rule;
    }
    case "path":
      return { type: "path", path: `${fieldPath(scope.field)}${linePath}` };
    case "list":
      return { type: "path", path: fieldPath(scope.field) };
  }
}

// The tag a section's wrapper carries for comments with no line of their own.
export function sectionTarget(scope: DiffSectionScope): {
  target: string | null;
  rule: string | null;
} {
  if (scope.kind === "rule") return { target: null, rule: scope.ruleId };
  if (scope.kind === "list") {
    return { target: `path:${fieldPath(scope.field)}`, rule: null };
  }
  return { target: null, rule: null };
}

function spotFor(scope: DiffSectionScope, linePath: string): LineSpot {
  const anchor = lineAnchor(scope, linePath);
  if (anchor.type === "path") return { anchor, target: `path:${anchor.path}` };
  if (anchor.type === "rule" && anchor.field) {
    return { anchor, target: `rule-field:${anchor.field}` };
  }
  return { anchor, target: null };
}

// The lines comments show on, by side: each one's spot. The after side
// holds a spot where both sides have it; the before side, what was removed.
export function lineSpots(
  scope: DiffSectionScope,
  a: string,
  b: string,
): Record<Side, Map<number, LineSpot>> {
  const spots: Record<Side, Map<number, LineSpot>> = {
    L: new Map(),
    R: new Map(),
  };
  if (scope.kind === "list") return spots;
  const paths = { L: jsonLinePaths(a), R: jsonLinePaths(b) };
  const seen = new Set<string>();
  // A rule itself sits on its first line, with its id.
  const keyOf = (path: string) =>
    scope.kind === "rule" ? (ruleField(path) ?? "") : path;
  (["R", "L"] as const).forEach((side) => {
    paths[side].forEach((path, i) => {
      const key = keyOf(path);
      if (seen.has(key)) return;
      seen.add(key);
      spots[side].set(i + 1, spotFor(scope, path));
    });
  });
  return spots;
}

// The spot in a section that shows a comment, as the page's lookup finds it:
// its own, else the nearest one above it, else its rule. A Feature Flag
// field's comment shows on the field's first line.
export function homeSpot(
  spots: LineSpot[],
  anchor: ReviewAnchor,
): LineSpot | null {
  const byTarget = (target: string) =>
    spots.find((s) => s.target === target) ?? null;
  switch (anchor.type) {
    case "field":
      return byTarget(`path:${fieldPath(anchor.field)}`);
    case "path":
      for (const path of pathAncestors(anchor.path)) {
        const spot = byTarget(`path:${path}`);
        if (spot) return spot;
      }
      return null;
    case "rule": {
      const sameRule = (s: LineSpot | null) =>
        s?.anchor.type === "rule" && s.anchor.ruleId === anchor.ruleId
          ? s
          : null;
      for (const field of anchor.field
        ? ruleFieldAncestors(anchor.field)
        : []) {
        const spot = sameRule(byTarget(`rule-field:${field}`));
        if (spot) return spot;
      }
      return (
        spots.find(
          (s) =>
            s.target === null &&
            s.anchor.type === "rule" &&
            s.anchor.ruleId === anchor.ruleId,
        ) ?? null
      );
    }
    case "comment":
      return null;
  }
}
