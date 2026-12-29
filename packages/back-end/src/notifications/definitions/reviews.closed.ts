import {
  defineNotification,
  revisionEvents,
} from "back-end/src/notifications/define";
import { actorName, participants, said } from "./reviews.shared";

const VERBS = {
  published: { past: "published", icon: "rocket" },
  discarded: { past: "discarded", icon: "trash" },
  recalled: { past: "recalled the review of", icon: "undo" },
} as const;

type ReviewClosedVerb = keyof typeof VERBS;

// The asks this closes are settled by the definitions that own them.
function closedDefinition(verb: ReviewClosedVerb) {
  return defineNotification({
    type: `reviews.${verb}`,
    kind: "info",
    on: revisionEvents([verb]),
    recipients: (e) => participants(e, { includeReviewers: true }),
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

export const reviewPublished = closedDefinition("published");
export const reviewDiscarded = closedDefinition("discarded");
export const reviewRecalled = closedDefinition("recalled");
