// [@Name](mention:user/u_123) and [@Team](mention:team/team_123), the tokens
// the back-end parses to notify whoever is mentioned in a review comment.
export type MentionType = "user" | "team";

export type MentionCandidate = { type: MentionType; id: string; name: string };

const MENTION_ID = /^[A-Za-z0-9_-]+$/;
const MENTION_HREF = /^mention:(user|team)\/([A-Za-z0-9_-]+)$/;
const MENTION_TOKEN = /\[(@[^\]]*)\]\(mention:(user|team)\/([A-Za-z0-9_-]+)\)/g;

export function mentionToken({ type, id, name }: MentionCandidate): string {
  const label = name.replace(/[[\]]/g, "").trim();
  return `[@${label}](mention:${type}/${id})`;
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
