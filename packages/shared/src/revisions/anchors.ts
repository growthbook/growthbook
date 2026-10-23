import type { ReviewAnchor } from "../validators/review-requests";

// Rules and fields exist only on Feature Flags; paths only on generic
// snapshots; any target can carry a comment.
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

// The ?anchor= form: "rule:<env>:<ruleId>", "comment:<id>", "field:<field>",
// "path:<pointer>", each part URI-encoded.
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
