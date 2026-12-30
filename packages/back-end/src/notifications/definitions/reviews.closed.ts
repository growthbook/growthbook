import { revisionEvents } from "back-end/src/notifications/define";
import { registerDefinition } from "back-end/src/notifications/registry";
import type { NotificationDefinition } from "back-end/src/notifications/types";
import {
  actorName,
  participants,
  said,
  toDrafters,
  toNoOne,
} from "./reviews.shared";

const VERBS = {
  published: { past: "published", icon: "rocket" },
  discarded: { past: "discarded", icon: "trash" },
  recalled: { past: "recalled the review of", icon: "undo" },
} as const;

type ReviewClosedVerb = keyof typeof VERBS;

function registerClosed(
  verb: ReviewClosedVerb,
  settles: Pick<NotificationDefinition, "closesOn" | "reportsEnd">,
) {
  registerDefinition({
    type: `reviews.${verb}`,
    kind: "info",
    on: revisionEvents([verb]),
    recipients: (e) => participants(e, { includeReviewers: true }),
    // A recall ends nothing: the draft can come back for review.
    priority: verb === "recalled" ? toNoOne : toDrafters,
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

registerClosed("published", { reportsEnd: true });
registerClosed("discarded", { reportsEnd: true });
registerClosed("recalled", {
  closesOn: [
    {
      events: revisionEvents(["published", "discarded", "reviewRequested"]),
      match: "entity",
    },
  ],
});
