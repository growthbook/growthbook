import {
  defineNotification,
  revisionEvents,
} from "back-end/src/notifications/define";
import {
  actorName,
  closesWithDraft,
  participants,
  said,
  toEveryone,
} from "./reviews.shared";

// A reviewer withdrew their verdict. Their ask is reopened by reviews.requested.
export const reviewRetracted = defineNotification({
  type: "reviews.retracted",
  kind: "info",
  on: revisionEvents(["reviewRetracted"]),
  recipients: (e) => participants(e, { includeReviewers: false }),
  priority: toEveryone,
  closesOn: [closesWithDraft],
  // Only while the draft is short a review because of it.
  stillNews: ({ actorId, live }) =>
    live.status === "pending-review" &&
    !live.verdicts?.some((v) => v.userId === actorId && !v.stale),
  render: (e, entity, { actor }) =>
    said({
      actor: actorName(actor),
      verb: "withdrew their review of",
      entity,
      icon: "undo",
    }),
  defaults: { "slack-dm": false, email: false },
});
