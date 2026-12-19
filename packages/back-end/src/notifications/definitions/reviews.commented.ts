import { isReaction } from "shared/enterprise";
import { recipientKey } from "shared/validators";
import {
  defineNotification,
  revisionEvents,
} from "back-end/src/notifications/define";
import {
  actorName,
  closesWithDraft,
  commentExcerpt,
  followsComment,
  newlyMentioned,
  participants,
  said,
  toNoOne,
} from "./reviews.shared";

export const reviewCommented = defineNotification({
  type: "reviews.commented",
  kind: "info",
  on: revisionEvents(["commented"]),
  // Anyone mentioned hears about this comment through mentions.created.
  // A reaction is a comment too, but too small to tell anyone about.
  recipients: (e) => {
    if (isReaction(e.anchor)) return [];
    const mentioned = new Set(newlyMentioned(e).map((m) => recipientKey(m)));
    return participants(e, {
      includeReviewers: true,
      includeThread: true,
    }).filter((r) => !mentioned.has(recipientKey(r)));
  },
  // Mentions are their own type.
  priority: toNoOne,
  ...followsComment,
  closesOn: [closesWithDraft],
  // Mentioned by an edit: the mention supersedes this row, as on first posting.
  removesOn: [
    ...followsComment.removesOn,
    { events: revisionEvents(["commentEdited"]), match: "mentioned" },
  ],
  render: (e, entity, { actor }) =>
    said({
      actor: actorName(actor),
      verb: "commented on",
      entity,
      icon: "message",
      detail: commentExcerpt(e),
    }),
  defaults: { "slack-dm": false, email: false },
});
