import type { NotificationInterface } from "shared/validators";
import {
  foldKey,
  refKey,
  type FoldFields,
} from "back-end/src/notifications/entities";
import { kindOf } from "back-end/src/notifications/registry";
import type { WorkItem } from "back-end/src/work/types";

// The badge shows "10+" past the cap and stops walking soon after, so a poll stays cheap.
export const BADGE_CAP = 10;
export const BADGE_WALK = 25;

type PairRow = Pick<
  NotificationInterface,
  "recipient" | "type" | "entity" | "commentId" | "open"
>;
type VisibleRow = PairRow & { actorId: string | null };
type PairFields = Omit<PairRow, "recipient">;

const liveAsk = (row: PairFields) => kindOf(row.type) === "action" && row.open;

// An open team ask pairs only with my own open ask, so an old row never hides a later cycle's.
function teamPairToken(row: PairFields) {
  return liveAsk(row) ? `open|${foldKey(row)}` : foldKey(row);
}

export function directPairTokens(row: PairFields) {
  const key = foldKey(row);
  return liveAsk(row) ? [key, `open|${key}`] : [key];
}

function ownTokens(rows: PairRow[]): Set<string> {
  return new Set(
    rows.filter((r) => r.recipient.type === "user").flatMap(directPairTokens),
  );
}

// `pairedDirect`: pair tokens of my own rows on other pages.
export function collapseTeamRows<T extends PairRow>(
  rows: T[],
  pairedDirect: Iterable<string> = [],
): T[] {
  const direct = new Set([...pairedDirect, ...ownTokens(rows)]);
  return rows.filter(
    (r) => r.recipient.type === "user" || !direct.has(teamPairToken(r)),
  );
}

export function unpairedTeamRows(rows: PairRow[]): FoldFields[] {
  const own = ownTokens(rows);
  return rows.filter(
    (r) => r.recipient.type === "team" && !own.has(teamPairToken(r)),
  );
}

export function pairTokens(rows: PairFields[]): string[] {
  return [...new Set(rows.flatMap(directPairTokens))];
}

export function isUnread(
  row: Pick<NotificationInterface, "readBy">,
  userId: string,
): boolean {
  return !row.readBy.includes(userId);
}

const COMMENTED = "reviews.commented";
const MENTION = "mentions.created";

export function teamCommentIds(
  rows: Pick<NotificationInterface, "recipient" | "type" | "commentId">[],
): string[] {
  return [
    ...new Set(
      rows.flatMap((r) =>
        r.recipient.type === "team" && r.type === COMMENTED && r.commentId
          ? [r.commentId]
          : [],
      ),
    ),
  ];
}

export function hideMentionedComments<
  T extends Pick<NotificationInterface, "recipient" | "type" | "commentId">,
>(rows: T[], mentionedCommentIds: Iterable<string> = []): T[] {
  const mentioned = new Set(mentionedCommentIds);
  for (const r of rows) {
    if (r.recipient.type === "user" && r.type === MENTION && r.commentId) {
      mentioned.add(r.commentId);
    }
  }
  return rows.filter(
    (r) =>
      r.recipient.type !== "team" ||
      r.type !== COMMENTED ||
      !r.commentId ||
      !mentioned.has(r.commentId),
  );
}

// Team rows also reach whoever caused them.
export function visibleRows<T extends VisibleRow>(
  rows: T[],
  userId: string,
  pairedDirect: Iterable<string> = [],
): T[] {
  return collapseTeamRows(
    rows.filter((r) => r.recipient.type === "user" || r.actorId !== userId),
    pairedDirect,
  );
}

// Keeps the first of each: the newest, or an open ask, which leads the page.
export function collapseRepeats<
  T extends Pick<NotificationInterface, "type" | "entity">,
>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    const key = `${r.type}|${refKey(r.entity)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function withoutOwed<
  T extends Pick<
    NotificationInterface,
    "type" | "entity" | "open" | "dateCreated"
  >,
>(rows: T[], work: Pick<WorkItem, "standsFor" | "subject" | "since">[]): T[] {
  const owedSince = new Map(
    work.flatMap((w) =>
      w.standsFor.map((t) => [`${t}|${refKey(w.subject)}`, w.since] as const),
    ),
  );
  return rows.filter((r) => {
    const since = owedSince.get(`${r.type}|${refKey(r.entity)}`);
    return !since || (!r.open && r.dateCreated < since);
  });
}

export function badgeCount(
  rows: VisibleRow[],
  userId: string,
  pairedDirect: Iterable<string> = [],
  mentionedCommentIds: Iterable<string> = [],
): number {
  return collapseRepeats(
    hideMentionedComments(
      visibleRows(rows, userId, pairedDirect),
      mentionedCommentIds,
    ),
  ).length;
}

// Bounds what no row write announces, such as losing project access or rows expiring.
const BADGE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function storedBadgeStands(
  stored: { versions: Record<string, number>; computedAt: Date } | null,
  versions: Record<string, number>,
  now: Date,
): boolean {
  if (!stored) return false;
  if (now.getTime() - stored.computedAt.getTime() > BADGE_MAX_AGE_MS) {
    return false;
  }
  const keys = Object.keys(versions);
  return (
    keys.length === Object.keys(stored.versions).length &&
    keys.every((k) => stored.versions[k] === versions[k])
  );
}
