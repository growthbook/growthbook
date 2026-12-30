import {
  askAnswered,
  liveReviewers,
  askFulfilled,
  sameReviewer,
  uniqueReviewerRefs,
  type ReviewerVerdict,
} from "shared/enterprise";
import {
  recipientKey,
  type NotificationPriority,
  type NotificationReason,
  type NotificationRecipient,
  type NotificationType,
  type RequestedReviewer,
  type ReviewerRef,
} from "shared/validators";
import {
  clipDetail,
  parseMentions,
  plainDetail,
} from "back-end/src/notifications/mentions";
import type {
  Hydrated,
  Rendered,
  RevisionEvent,
  SentenceParts,
} from "back-end/src/notifications/types";
import { revisionEvents } from "back-end/src/notifications/define";

export function actorName(actor: Hydrated | null): string {
  return actor?.name || "Someone";
}

export function objectName(entity: Hydrated): string {
  // Not loaded: claim neither that it is gone nor hidden.
  if (entity.failed) return "a draft";
  if (!entity.exists) return "a deleted draft";
  if (!entity.canView) return "a draft you no longer have access to";
  return entity.name;
}

function sentenceText(s: SentenceParts): string {
  const head = [s.actorName, s.verb, s.objectName].filter(Boolean).join(" ");
  const titled = s.title ? `${head} (${s.title})` : head;
  return s.suffix ? `${titled} ${s.suffix}` : titled;
}

// For channels that show the title on a context line of its own.
export function headline(rendered: Rendered): string {
  return rendered.sentence
    ? sentenceText({ ...rendered.sentence, title: null })
    : rendered.title;
}

export function contextLine(parts: (string | null)[]): string | null {
  const shown = parts.filter((p): p is string => !!p);
  return shown.length ? shown.join(" · ") : null;
}

function entityTitle(entity: Hydrated): string | null {
  return entity.exists && entity.canView ? (entity.title ?? null) : null;
}

export function said({
  actor,
  verb,
  entity,
  icon,
  suffix,
  detail = null,
}: {
  actor: string | null;
  verb: string;
  entity: Hydrated;
  icon: string;
  suffix?: string;
  detail?: string | null;
}): Rendered {
  const sentence: SentenceParts = {
    actorName: actor,
    verb,
    objectName: objectName(entity),
    title: entityTitle(entity),
    ...(suffix ? { suffix } : {}),
  };
  return {
    title: sentenceText(sentence),
    icon,
    sentence,
    // The stored text is hidden from someone who lost access.
    detail: entity.canView ? detail : null,
  };
}

export function teamName(team: Hydrated | null): string {
  return team?.canView && team.name ? team.name : "your team";
}

export function excerpt(text: string | undefined | null): string | null {
  const trimmed = (text ?? "").trim();
  return plainDetail(trimmed)?.trim() ? clipDetail(trimmed) : null;
}

export const commentExcerpt = (e: RevisionEvent | null) =>
  excerpt(e?.reviewComment);

const user = (userId: string): NotificationRecipient => ({
  type: "user",
  userId,
});

export function participants(
  e: RevisionEvent,
  {
    includeReviewers,
    includeThread = false,
  }: { includeReviewers: boolean; includeThread?: boolean },
): NotificationRecipient[] {
  return uniqueReviewerRefs([
    ...(e.authorId ? [user(e.authorId)] : []),
    ...e.contributorIds.map(user),
    ...(includeReviewers ? e.requestedReviewers : []),
    ...(includeThread ? e.threadParticipantIds.map(user) : []),
  ]);
}

export function newlyMentioned(e: RevisionEvent): ReviewerRef[] {
  if (e.verb !== "commentEdited") return e.mentioned;
  const before = new Set(
    parseMentions(e.previousComment ?? "").map((m) => recipientKey(m)),
  );
  return e.mentioned.filter((m) => !before.has(recipientKey(m)));
}

export const toEveryone = (): NotificationPriority => "important";
export const toNoOne = (): NotificationPriority => "normal";
export const toDrafters = (reason: NotificationReason): NotificationPriority =>
  reason === "author" || reason === "contributor" ? "important" : "normal";

export function isReRequested(
  e: RevisionEvent | null,
  recipient: NotificationRecipient,
): boolean {
  if (e?.verb !== "reviewersChanged") return false;
  const key = recipientKey(recipient);
  return e.reRequested.some((r) => recipientKey(r) === key);
}

export function reasonFor(
  type: NotificationType,
  e: RevisionEvent | null,
  recipient: NotificationRecipient,
): NotificationReason {
  if (type === "mentions.created") return "mention";
  if (recipient.type === "team") return "team";
  if (e && recipient.userId === e.authorId) return "author";
  if (e?.contributorIds.includes(recipient.userId)) return "contributor";
  return "direct";
}

export const closesWithDraft = {
  events: revisionEvents(["published", "discarded", "recalled"]),
  match: "entity" as const,
};
// A verdict answers the reviewer's own ask and their requested teams'.
export const closesOnVerdict = {
  events: revisionEvents(["approved", "changesRequested"]),
  match: "reviewer" as const,
};
export const followsComment = {
  perComment: true,
  updatesOn: [
    { events: revisionEvents(["commentEdited"]), match: "comment" as const },
  ],
  removesOn: [
    { events: revisionEvents(["commentDeleted"]), match: "comment" as const },
  ],
};

export function fulfilledTeamIds(
  requested: RequestedReviewer[] | undefined | null,
  verdicts: ReviewerVerdict[],
  membersOf: (teamId: string) => string[],
): string[] {
  return liveReviewers(requested).flatMap((r) =>
    r.type === "team" && askFulfilled(r, verdicts, membersOf) ? [r.teamId] : [],
  );
}

export const TERMINAL_STATUSES = new Set(["published", "merged", "discarded"]);

export function liveAsk(
  recipient: ReviewerRef,
  asks: RequestedReviewer[],
): RequestedReviewer | null {
  return liveReviewers(asks).find((a) => sameReviewer(a, recipient)) ?? null;
}

// Asks the factory did not load settle nothing.
export function askStillOpen(
  recipient: ReviewerRef,
  asks: RequestedReviewer[] | undefined,
): boolean {
  if (asks === undefined) return true;
  const ask = liveAsk(recipient, asks);
  return !!ask && !askAnswered(ask);
}

export type Answer = { at: Date; by: string };

// Counts a verdict gone stale since; one with no date is older than any event.
export function answerSince(
  recipient: ReviewerRef,
  verdicts: ReviewerVerdict[] | undefined,
  membersOf: (teamId: string) => string[],
  since: Date,
): Answer | null {
  const who = new Set(
    recipient.type === "user"
      ? [recipient.userId]
      : membersOf(recipient.teamId),
  );
  let answer: Answer | null = null;
  for (const v of verdicts ?? []) {
    const at = v.dateCreated ? new Date(v.dateCreated) : null;
    if (!who.has(v.userId) || !at || at.getTime() <= since.getTime()) continue;
    if (!answer || at.getTime() > answer.at.getTime()) {
      answer = { at, by: v.userId };
    }
  }
  return answer;
}
