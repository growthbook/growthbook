import type { EventName } from "shared/types/events/base-types";
import { registerDefinition } from "back-end/src/notifications/registry";
import type { NotificationDefinition } from "back-end/src/notifications/types";

// Every resource with review events. Same verbs on each.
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

// "<resource>.revision.<verb>" for every resource with review events.
export function revisionEvents(verbs: ReviewEventVerb[]): EventName[] {
  return REVIEW_RESOURCES.flatMap((resource) =>
    verbs.map((verb) => `${resource}.revision.${verb}` as const),
  );
}

export function defineNotification(
  def: NotificationDefinition,
): NotificationDefinition {
  registerDefinition(def);
  return def;
}
