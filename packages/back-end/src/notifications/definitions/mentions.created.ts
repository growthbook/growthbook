import { revisionEvents } from "back-end/src/notifications/define";
import { registerDefinition } from "back-end/src/notifications/registry";
import {
  actorName,
  answerSince,
  closesOnVerdict,
  closesWithDraft,
  commentExcerpt,
  followsComment,
  liveAsk,
  newlyMentioned,
  said,
  teamName,
  toEveryone,
} from "./reviews.shared";

const VERDICTS = new Set(["approved", "changesRequested"]);

registerDefinition({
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
  priority: toEveryone,
  closesOn: [closesWithDraft, closesOnVerdict],
  // closesOnVerdict reaches a team only through its ask; a comment can also follow the publish.
  stillOpen: ({ recipient, since, live, membersOf }) =>
    answerSince(recipient, live.verdicts, membersOf, since) === null ||
    (recipient.type === "team" && !liveAsk(recipient, live.asks ?? [])),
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
