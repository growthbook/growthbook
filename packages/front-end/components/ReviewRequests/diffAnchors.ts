import type { ReviewAnchor } from "shared/validators";

// Raw diff lines use the cards' anchors, so a comment shows in both views.

export type Side = "L" | "R";

export type DiffSectionScope =
  | { kind: "rule"; ruleId: string; env: string }
  | { kind: "path"; field: string }
  | { kind: "list"; field: string };

// `target` is the tag `changeElement` finds; a whole rule is found by its section.
export type LineSpot = { anchor: ReviewAnchor; target: string | null };

export const escapePointer = (key: string) =>
  key.replace(/~/g, "~0").replace(/\//g, "~1");
const unescapePointer = (key: string) =>
  key.replace(/~1/g, "/").replace(/~0/g, "~");

const KEY_LINE = /^("(?:[^"\\]|\\.)*"): ?(.*)$/;

// The JSON Pointer of each line of `JSON.stringify(value, null, 2)`.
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

function ruleField(linePath: string): string | null {
  const key = pathSegments(linePath)[0];
  return key && key !== "id" ? linePath.slice(1) : null;
}

export function ruleFieldAncestors(field: string): string[] {
  return pathAncestors(`/${field}`).map((p) => p.slice(1));
}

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

export function sectionTarget(scope: DiffSectionScope): {
  target: string | null;
  rule: string | null;
} {
  return {
    target: scope.kind === "list" ? `path:${fieldPath(scope.field)}` : null,
    rule: scope.kind === "rule" ? scope.ruleId : null,
  };
}

function spotFor(scope: DiffSectionScope, linePath: string): LineSpot {
  const anchor = lineAnchor(scope, linePath);
  if (anchor.type === "path") return { anchor, target: `path:${anchor.path}` };
  if (anchor.type === "rule" && anchor.field) {
    return { anchor, target: `rule-field:${anchor.field}` };
  }
  return { anchor, target: null };
}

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

// Must land where `changeElement` finds the same comment.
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
