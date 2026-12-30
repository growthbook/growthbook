import { isInReviewCycle } from "shared/enterprise";
import {
  defineNotification,
  revisionEvents,
} from "back-end/src/notifications/define";
import {
  actorName,
  answerSince,
  askStillOpen,
  closesOnVerdict,
  closesWithDraft,
  commentExcerpt,
  isReRequested,
  said,
  teamName,
  toEveryone,
} from "./reviews.shared";

// One ask per requested member or team. A re-request folds into the open ask,
// or opens a new one, pointing at the reviewersChanged event that made it.
export const reviewRequested = defineNotification({
  type: "reviews.requested",
  kind: "action",
  shownAsWork: true,
  on: revisionEvents(["reviewRequested", "reviewersChanged"]),
  recipients: (e) =>
    e.verb === "reviewersChanged"
      ? [...e.added, ...e.reRequested]
      : e.requestedReviewers,
  priority: toEveryone,
  closesOn: [
    closesWithDraft,
    closesOnVerdict,
    { events: revisionEvents(["reviewersChanged"]), match: "removed" },
  ],
  reopensOn: [
    { events: revisionEvents(["reviewRetracted"]), match: "reviewer" },
  ],
  // A field the factory did not load settles nothing. An ask answered without
  // a verdict (dismissed, or commented on) is closed by closeAnsweredAsks.
  stillOpen: ({ recipient, since, live, membersOf }) =>
    live.exists &&
    (live.status === undefined || isInReviewCycle(live.status)) &&
    askStillOpen(recipient, live.asks) &&
    answerSince(recipient, live.verdicts, membersOf, since) === null,
  render: (e, entity, { recipient, actor, team }) =>
    said({
      actor: actorName(actor),
      verb:
        recipient.type === "team"
          ? `asked ${teamName(team)} to review`
          : "asked you to review",
      entity,
      icon: "clipboard",
      suffix: isReRequested(e, recipient) ? "again" : undefined,
      detail: commentExcerpt(e),
    }),
  defaults: { "slack-dm": true, email: false },
});
