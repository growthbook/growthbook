import { NOTIFICATION_DETAIL_MAX, type ReviewerRef } from "shared/validators";

// [@Name](mention:user/u_123) tokens, as the comment editor writes them. A
// stored excerpt keeps them so each channel can render the mention its way.
const MENTION_SOURCE = String.raw`\[(@[^\]]*)\]\(mention:(user|team)\/([A-Za-z0-9_-]+)\)`;
const mentionRegex = () => new RegExp(MENTION_SOURCE, "g");

// A mention names a member or a team, the same refs a review ask uses.
export function parseMentions(text: string): ReviewerRef[] {
  const seen = new Set<string>();
  const out: ReviewerRef[] = [];
  for (const m of text.matchAll(mentionRegex())) {
    const key = `${m[2]}:${m[3]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(
      m[2] === "user"
        ? { type: "user", userId: m[3] }
        : { type: "team", teamId: m[3] },
    );
  }
  return out;
}

// Cuts to max without splitting a mention token.
export function clipDetail(
  text: string,
  max: number = NOTIFICATION_DETAIL_MAX,
): string {
  if (text.length <= max) return text;
  let cut = max;
  for (const m of text.matchAll(mentionRegex())) {
    const start = m.index ?? 0;
    if (start >= max) break;
    if (start + m[0].length > max) {
      cut = start;
      break;
    }
  }
  return text.slice(0, cut).trimEnd();
}

export function plainDetail(detail: string | null): string | null {
  return detail === null ? null : detail.replace(mentionRegex(), "$1");
}

export function escapeMrkdwn(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// Escaped Slack mrkdwn; a mention of someone linked in this workspace becomes
// a real <@U…> mention, anyone else stays "@Name".
export function slackDetail(
  detail: string,
  slackUserIds: Map<string, string>,
): string {
  let out = "";
  let last = 0;
  for (const m of detail.matchAll(mentionRegex())) {
    const start = m.index ?? 0;
    out += escapeMrkdwn(detail.slice(last, start));
    const slackUserId = m[2] === "user" ? slackUserIds.get(m[3]) : undefined;
    out += slackUserId ? `<@${slackUserId}>` : escapeMrkdwn(m[1]);
    last = start + m[0].length;
  }
  return out + escapeMrkdwn(detail.slice(last));
}
