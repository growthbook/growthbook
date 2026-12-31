import { isReaction } from "shared/enterprise";
import { recipientKey } from "shared/validators";
import { revisionEvents } from "back-end/src/notifications/define";
import { registerDefinition } from "back-end/src/notifications/registry";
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

registerDefinition({
  type: "reviews.commented",
  kind: "info",
  on: revisionEvents(["commented"]),
  // Anyone mentioned hears about this comment through mentions.created.
  recipients: (e) => {
    if (isReaction(e.anchor)) return [];
    const mentioned = new Set(newlyMentioned(e).map((m) => recipientKey(m)));
    return participants(e, {
      includeReviewers: true,
      includeThread: true,
    }).filter((r) => !mentioned.has(recipientKey(r)));
  },
  priority: toNoOne,
  ...followsComment,
  closesOn: [closesWithDraft],
  // For someone an edit mentions, the mention supersedes this row.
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
