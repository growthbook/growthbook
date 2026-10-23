import {
  defineNotification,
  revisionEvents,
} from "back-end/src/notifications/define";
import {
  actorName,
  closesOnVerdict,
  closesWithDraft,
  commentExcerpt,
  followsComment,
  newlyMentioned,
  said,
  teamName,
} from "./reviews.shared";

const VERDICTS = new Set(["approved", "changesRequested"]);

// Someone was @mentioned in a comment. An ask of that person, whatever kind of
// comment it sat in. Editing a comment to add a mention tells only the new
// names.
export const mentionCreated = defineNotification({
  type: "mentions.created",
  kind: "action",
  on: revisionEvents([
    "commented",
    "approved",
    "changesRequested",
    "commentEdited",
  ]),
  recipients: (e) => {
    // The verdict already reaches the author and contributors.
    const told = VERDICTS.has(e.verb)
      ? new Set([e.authorId, ...e.contributorIds])
      : new Set<string | null>();
    return newlyMentioned(e).filter(
      (r) => r.type !== "user" || !told.has(r.userId),
    );
  },
  closesOn: [closesWithDraft, closesOnVerdict],
  ...followsComment,
  render: (e, entity, { recipient, actor, team }) =>
    said({
      actor: actorName(actor),
      verb:
        recipient.type === "team"
          ? `mentioned ${teamName(team)} on`
          : "mentioned you on",
      entity,
      icon: "at-sign",
      detail: commentExcerpt(e),
    }),
  defaults: { "slack-dm": true, email: false },
});
