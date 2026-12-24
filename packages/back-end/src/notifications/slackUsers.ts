// GrowthBook user -> Slack user for the notifications app, without GrowthBot.
// An explicit slackuserlinks row wins; otherwise the user's verified email is
// matched with users.lookupByEmail. Matches are cached in process only, never
// written to slackuserlinks: those rows authenticate Slack users to GrowthBot,
// and an email match must not grant that.

// string: found. null: no Slack user has that email. undefined: lookup failed.
export type SlackEmailLookup = (
  email: string,
) => Promise<string | null | undefined>;

export type SlackCandidate = {
  id: string;
  email?: string | null;
  verified?: boolean;
};

type CacheEntry = { slackUserId: string | null; checkedAt: number };

export const FOUND_TTL_MS = 24 * 60 * 60 * 1000;
// Short, so a user who fixes their email isn't stuck as unlinked.
export const NOT_FOUND_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 10_000;
const LOOKUP_CONCURRENCY = 4;

export class SlackEmailCache {
  private entries = new Map<string, CacheEntry>();

  private key(teamId: string, email: string) {
    return `${teamId}:${email.toLowerCase()}`;
  }

  get(teamId: string, email: string, now: number): string | null | undefined {
    const key = this.key(teamId, email);
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    const ttl = entry.slackUserId ? FOUND_TTL_MS : NOT_FOUND_TTL_MS;
    if (now - entry.checkedAt >= ttl) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.slackUserId;
  }

  set(teamId: string, email: string, slackUserId: string | null, now: number) {
    const key = this.key(teamId, email);
    this.entries.delete(key);
    this.entries.set(key, { slackUserId, checkedAt: now });
    while (this.entries.size > MAX_CACHE_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  clear() {
    this.entries.clear();
  }
}

export const slackEmailCache = new SlackEmailCache();

export function lookupEmail(user: SlackCandidate): string | null {
  return user.verified && user.email ? user.email.trim().toLowerCase() : null;
}

// Per user: a Slack id, null when they have no verified email or no Slack
// user matches it, absent when the lookup failed and should be retried.
export async function resolveSlackUserIds({
  teamId,
  users,
  links,
  lookup,
  cache = slackEmailCache,
  now = Date.now(),
}: {
  teamId: string;
  users: SlackCandidate[];
  links: Map<string, string>;
  lookup: SlackEmailLookup;
  cache?: SlackEmailCache;
  now?: number;
}): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const pending = new Map<string, string[]>();
  for (const user of users) {
    const linked = links.get(user.id);
    if (linked) {
      out.set(user.id, linked);
      continue;
    }
    const email = lookupEmail(user);
    if (!email) {
      out.set(user.id, null);
      continue;
    }
    const cached = cache.get(teamId, email, now);
    if (cached !== undefined) {
      out.set(user.id, cached);
      continue;
    }
    pending.set(email, [...(pending.get(email) ?? []), user.id]);
  }

  const emails = [...pending.keys()];
  for (let i = 0; i < emails.length; i += LOOKUP_CONCURRENCY) {
    await Promise.all(
      emails.slice(i, i + LOOKUP_CONCURRENCY).map(async (email) => {
        const slackUserId = await lookup(email).catch(() => undefined);
        if (slackUserId === undefined) return;
        cache.set(teamId, email, slackUserId, now);
        for (const id of pending.get(email) ?? []) out.set(id, slackUserId);
      }),
    );
  }
  return out;
}
