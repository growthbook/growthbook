import type { ReviewAnchor } from "../validators/review-requests";

export function isAnchorAllowedFor(
  anchor: ReviewAnchor,
  targetType: string,
): boolean {
  switch (anchor.type) {
    case "comment":
      return true;
    case "rule":
    case "field":
      return targetType === "feature";
    case "path":
      return targetType !== "feature";
  }
}

const enc = encodeURIComponent;

export function encodeAnchor(anchor: ReviewAnchor): string {
  switch (anchor.type) {
    case "comment":
      return `comment:${enc(anchor.id)}`;
    case "rule":
      return `rule:${enc(anchor.env)}:${enc(anchor.ruleId)}`;
    case "field":
      return `field:${enc(anchor.field)}`;
    case "path":
      return `path:${enc(anchor.path)}`;
  }
}

export function parseAnchor(
  raw: string | null | undefined,
): ReviewAnchor | null {
  if (!raw) return null;
  const parts = raw.split(":");
  let decoded: string[];
  try {
    decoded = parts.slice(1).map((p) => decodeURIComponent(p));
  } catch {
    return null;
  }
  const [type] = parts;
  if (type === "rule" && decoded.length === 2 && decoded[0] && decoded[1]) {
    return { type, env: decoded[0], ruleId: decoded[1] };
  }
  if (decoded.length !== 1) return null;
  const [value] = decoded;
  if (type === "comment" && value) return { type, id: value };
  if (type === "field" && value) return { type, field: value };
  if (type === "path") return { type, path: value };
  return null;
}
