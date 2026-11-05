// [@Name](mention:user/u_123) and [@Team](mention:team/team_123), the tokens
// the back-end parses to notify whoever is mentioned in a review comment.
export type MentionType = "user" | "team";

export type MentionCandidate = {
  type: MentionType;
  id: string;
  name: string;
  // Muted text after the name in the picker: an email prefix or a team size.
  hint?: string;
};

export type Mention = Pick<MentionCandidate, "type" | "id" | "name">;

const MENTION_ID = /^[A-Za-z0-9_-]+$/;
const MENTION_HREF = /^mention:(user|team)\/([A-Za-z0-9_-]+)$/;
const MENTION_TOKEN = /\[(@[^\]]*)\]\(mention:(user|team)\/([A-Za-z0-9_-]+)\)/g;
// One token anywhere in a string, for the editor's markdown import.
export const MENTION_TOKEN_IMPORT = new RegExp(MENTION_TOKEN.source);
// One token ending the string, for the editor's as-you-type conversion.
export const MENTION_TOKEN_TYPED = new RegExp(`${MENTION_TOKEN.source}$`);

export function mentionLabel(name: string): string {
  return name.replace(/[[\]]/g, "").trim();
}

export function mentionToken({ type, id, name }: Mention): string {
  return `[@${mentionLabel(name)}](mention:${type}/${id})`;
}

// The capture groups of a MENTION_TOKEN_* match as a mention.
export function mentionFromMatch(match: RegExpMatchArray): Mention {
  return {
    name: match[1].replace(/^@/, ""),
    type: match[2] as MentionType,
    id: match[3],
  };
}

export function memberMentionHint(email: string): string {
  const at = email.indexOf("@");
  return at > 0 ? email.slice(0, at + 1) : email;
}

export function teamMentionHint(memberCount: number): string {
  return `team · ${memberCount}`;
}

export function isMentionHref(href: string): boolean {
  return MENTION_HREF.test(href);
}

export function parseMentionHref(
  href: string,
): { type: MentionType; id: string } | null {
  const m = MENTION_HREF.exec(href);
  if (!m) return null;
  return { type: m[1] as MentionType, id: m[2] };
}

export function mentionsToPlainText(text: string): string {
  return text.replace(MENTION_TOKEN, "$1");
}

function matchRank(name: string, query: string): number {
  const lower = name.toLowerCase();
  if (lower.startsWith(query)) return 0;
  if (lower.split(/\s+/).some((word) => word.startsWith(query))) return 1;
  return lower.includes(query) ? 2 : -1;
}

// Members first, then teams; within each, names starting with the query lead.
export function filterMentionCandidates(
  candidates: MentionCandidate[],
  query: string,
  limit = 8,
): MentionCandidate[] {
  const q = query.trim().toLowerCase();
  return candidates
    .map((c, index) => ({ c, index, rank: matchRank(c.name, q) }))
    .filter(({ c, rank }) => rank >= 0 && !!c.name && MENTION_ID.test(c.id))
    .sort(
      (a, b) =>
        Number(a.c.type === "team") - Number(b.c.type === "team") ||
        a.rank - b.rank ||
        a.index - b.index,
    )
    .slice(0, limit)
    .map(({ c }) => c);
}
