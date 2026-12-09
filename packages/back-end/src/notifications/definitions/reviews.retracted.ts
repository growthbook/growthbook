import {
  defineNotification,
  revisionEvents,
} from "back-end/src/notifications/define";
import {
  actorName,
  closesWithDraft,
  participants,
  said,
} from "./reviews.shared";

// A reviewer withdrew their verdict. Their ask is reopened by reviews.requested.
export const reviewRetracted = defineNotification({
  type: "reviews.retracted",
  kind: "info",
  on: revisionEvents(["reviewRetracted"]),
  recipients: (e) => participants(e, { includeReviewers: false }),
  closesOn: [closesWithDraft],
  render: (e, entity, { actor }) =>
    said({
      actor: actorName(actor),
      verb: "withdrew their review of",
      entity,
      icon: "undo",
    }),
  defaults: { "slack-dm": false, email: false },
});
