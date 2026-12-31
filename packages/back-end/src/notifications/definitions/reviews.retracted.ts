import { revisionEvents } from "back-end/src/notifications/define";
import { registerDefinition } from "back-end/src/notifications/registry";
import {
  actorName,
  closesWithDraft,
  participants,
  said,
  toEveryone,
} from "./reviews.shared";

registerDefinition({
  type: "reviews.retracted",
  kind: "info",
  on: revisionEvents(["reviewRetracted"]),
  recipients: (e) => participants(e, { includeReviewers: false }),
  priority: toEveryone,
  closesOn: [closesWithDraft],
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
