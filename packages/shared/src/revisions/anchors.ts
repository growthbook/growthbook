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
    // A line of a Feature Flag field's JSON, or of any other entity's.
    case "path":
      return true;
  }
}

export const isReaction = (anchor: ReviewAnchor | null | undefined) =>
  anchor?.type === "comment" && !!anchor.reaction;

// What a list or a count of comments takes in: no reactions, nothing deleted.
export const isShownComment = (entry: {
  anchor?: ReviewAnchor | null;
  deleted?: unknown;
}) => !entry.deleted && !isReaction(entry.anchor);

// One emoji: pictographs with their joiners, skin tones and flag letters.
const ONE_EMOJI =
  /^(?=.*(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3))(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200d|\ufe0f|\u20e3|[#*0-9])+$/u;

// An org's own icon, by name: ":gb:". Stored as written, to be drawn once
// orgs can add icons.
const SHORTCODE = /^:[a-z0-9_+-]{1,32}:$/;

// Why a reaction can't be written, or null when it can (or isn't one).
export function reactionError(
  anchor: ReviewAnchor | null | undefined,
  isComment: boolean,
  text: string,
): string | null {
  if (!isReaction(anchor)) return null;
  if (!isComment) return "A reaction can't carry a verdict";
  if (SHORTCODE.test(text)) return null;
  if (text.length > 32 || !ONE_EMOJI.test(text)) {
    return "A reaction must be a single emoji or an icon name like :gb:";
  }
  return null;
}

const enc = encodeURIComponent;

export function encodeAnchor(anchor: ReviewAnchor): string {
  switch (anchor.type) {
    case "comment":
      return `comment:${enc(anchor.id)}`;
    case "rule":
      return `rule:${enc(anchor.env)}:${enc(anchor.ruleId)}${
        anchor.field ? `:${enc(anchor.field)}` : ""
      }`;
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
  if (type === "rule" && decoded[0] && decoded[1]) {
    if (decoded.length === 2) {
      return { type, env: decoded[0], ruleId: decoded[1] };
    }
    if (decoded.length === 3 && decoded[2]) {
      return { type, env: decoded[0], ruleId: decoded[1], field: decoded[2] };
    }
  }
  if (decoded.length !== 1) return null;
  const [value] = decoded;
  if (type === "comment" && value) return { type, id: value };
  if (type === "field" && value) return { type, field: value };
  if (type === "path") return { type, path: value };
  return null;
}
