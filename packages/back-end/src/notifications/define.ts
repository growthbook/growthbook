import type { EventName } from "shared/types/events/base-types";

export const REVIEW_RESOURCES = [
  "feature",
  "savedGroup",
  "constant",
  "config",
] as const;

export const REVIEW_EVENT_VERBS = [
  "reviewRequested",
  "reviewersChanged",
  "approved",
  "changesRequested",
  "reviewRetracted",
  "commented",
  "commentEdited",
  "commentDeleted",
  "published",
  "discarded",
  "recalled",
] as const;
export type ReviewEventVerb = (typeof REVIEW_EVENT_VERBS)[number];

export function isReviewEventVerb(verb: string): verb is ReviewEventVerb {
  return (REVIEW_EVENT_VERBS as readonly string[]).includes(verb);
}

export function revisionEvents(verbs: ReviewEventVerb[]): EventName[] {
  return REVIEW_RESOURCES.flatMap((resource) =>
    verbs.map((verb) => `${resource}.revision.${verb}` as const),
  );
}
