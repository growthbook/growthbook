import { uniqueReviewerRefs } from "shared/enterprise";
import { MENTION_TOKEN_SOURCE } from "shared/util";
import { NOTIFICATION_DETAIL_MAX, type ReviewerRef } from "shared/validators";

const mentionRegex = () => new RegExp(MENTION_TOKEN_SOURCE, "g");

export function parseMentions(text: string): ReviewerRef[] {
  return uniqueReviewerRefs(
    [...text.matchAll(mentionRegex())].map((m) =>
      m[2] === "user"
        ? { type: "user", userId: m[3] }
        : { type: "team", teamId: m[3] },
    ),
  );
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
