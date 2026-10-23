import {
  defineNotification,
  revisionEvents,
} from "back-end/src/notifications/define";
import {
  actorName,
  closesOnVerdict,
  closesWithDraft,
  commentExcerpt,
  isReRequested,
  said,
  teamName,
} from "./reviews.shared";

// One ask per requested member or team. A re-request folds into the open ask,
// or opens a new one, pointing at the reviewersChanged event that made it.
export const reviewRequested = defineNotification({
  type: "reviews.requested",
  kind: "action",
  on: revisionEvents(["reviewRequested", "reviewersChanged"]),
  recipients: (e) =>
    e.verb === "reviewersChanged"
      ? [...e.added, ...e.reRequested]
      : e.requestedReviewers,
  closesOn: [
    closesWithDraft,
    closesOnVerdict,
    { events: revisionEvents(["reviewersChanged"]), match: "removed" },
  ],
  reopensOn: [
    { events: revisionEvents(["reviewRetracted"]), match: "reviewer" },
  ],
  render: (e, entity, { recipient, actor, team }) =>
    said({
      actor: actorName(actor),
      verb:
        recipient.type === "team"
          ? `asked ${teamName(team)} to review`
          : "asked you to review",
      entity,
      icon: "eye",
      suffix: isReRequested(e, recipient) ? "again" : undefined,
      detail: commentExcerpt(e),
    }),
  defaults: { "slack-dm": true, email: false },
});
