import {
  defineNotification,
  revisionEvents,
} from "back-end/src/notifications/define";
import type { NotificationDefinition } from "back-end/src/notifications/types";
import { actorName, participants, said } from "./reviews.shared";

const VERBS = {
  published: { past: "published", icon: "rocket" },
  discarded: { past: "discarded", icon: "trash" },
  recalled: { past: "recalled the review of", icon: "undo" },
} as const;

type ReviewClosedVerb = keyof typeof VERBS;

// The asks this closes are settled by the definitions that own them.
function closedDefinition(
  verb: ReviewClosedVerb,
  settles: Pick<NotificationDefinition, "closesOn" | "reportsEnd">,
) {
  return defineNotification({
    type: `reviews.${verb}`,
    kind: "info",
    on: revisionEvents([verb]),
    recipients: (e) => participants(e, { includeReviewers: true }),
    ...settles,
    render: (e, entity, { actor }) =>
      said({
        actor: actorName(actor),
        verb: VERBS[verb].past,
        entity,
        icon: VERBS[verb].icon,
      }),
    defaults: { "slack-dm": false, email: false },
  });
}

export const reviewPublished = closedDefinition("published", {
  reportsEnd: true,
});
export const reviewDiscarded = closedDefinition("discarded", {
  reportsEnd: true,
});
// Old news once the draft ends, or is back in review.
export const reviewRecalled = closedDefinition("recalled", {
  closesOn: [
    {
      events: revisionEvents(["published", "discarded", "reviewRequested"]),
      match: "entity",
    },
  ],
});
