import type { NotificationInterface } from "shared/validators";
import {
  foldKey,
  refKey,
  type FoldFields,
} from "back-end/src/notifications/entities";
import { kindOf } from "back-end/src/notifications/registry";

export const BADGE_LIMIT = 100;
// The badge reads exactly up to here and shows "10+" past it. Its walk stops
// soon after, so each poll reads a few rows however full the inbox is.
export const BADGE_CAP = 10;
export const BADGE_WALK = 25;

type PairRow = Pick<
  NotificationInterface,
  "recipient" | "type" | "entity" | "commentId" | "open"
>;
type VisibleRow = PairRow & { actorId: string | null };
type PairFields = Omit<PairRow, "recipient">;

const liveAsk = (row: PairFields) => kindOf(row.type) === "action" && row.open;

// An open team ask pairs only with an open ask of mine on the same fold key,
// so a personal row from an earlier cycle never hides a later cycle's team
// ask. Anything else pairs on the fold key alone, keeping history single.
export function teamPairToken(row: PairFields) {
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

// When I was named and my team was asked too, I see only my own row.
// `pairedDirect` carries pair tokens of my own rows that are not in `rows`
// (another page), so the collapse does not depend on where a page breaks.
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

// Shared rows also reach whoever caused them; I am never told about my own
// action.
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

// The first page leads with every open ask, so a request still waiting on me is
// never pushed out of sight by newer rows; later pages leave those out, having
// shown them already.
export function withOpenAsks<T extends { id: string }>(
  openAsks: T[],
  recent: T[],
  firstPage: boolean,
): T[] {
  const open = new Set(openAsks.map((r) => r.id));
  const rest = recent.filter((r) => !open.has(r.id));
  return firstPage ? [...openAsks, ...rest] : rest;
}

// Repeats of one kind of news about one subject show once, as the first row
// (the newest, or an open ask, which leads the page).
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

// What the bell shows by default, so the two always agree. `rows` are my
// relevant rows (relevantRowsQuery).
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

// How long a stored badge stands with nothing changed: bounds what no row
// write announces, such as losing access to a project or rows expiring.
export const BADGE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// A stored badge stands while it was counted from exactly these recipients
// (me and my teams now) at their current versions.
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
