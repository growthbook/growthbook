import { isInReviewCycle } from "shared/enterprise";
import { revisionEvents } from "back-end/src/notifications/define";
import { registerDefinition } from "back-end/src/notifications/registry";
import type { Hydrated, RevisionEvent } from "back-end/src/notifications/types";
import {
  actorName,
  closesWithDraft,
  commentExcerpt,
  participants,
  said,
  toEveryone,
} from "./reviews.shared";

const VERDICT_VERBS = {
  approved: "approved",
  "changes-requested": "requested changes on",
} as const;

// An edit of the note does not carry the verdict, so read the reviewer's latest.
function verdictVerb(e: RevisionEvent | null, entity: Hydrated): string {
  if (e?.verb === "approved") return VERDICT_VERBS.approved;
  if (e?.verb === "changesRequested") {
    return VERDICT_VERBS["changes-requested"];
  }
  const [latest] = (entity.verdicts ?? [])
    .filter((v) => v.userId === e?.actorId)
    .sort(
      (a, b) =>
        (b.dateCreated?.getTime() ?? 0) - (a.dateCreated?.getTime() ?? 0),
    );
  return latest ? VERDICT_VERBS[latest.decision] : "reviewed";
}

registerDefinition({
  type: "reviews.verdict",
  kind: "info",
  on: revisionEvents(["approved", "changesRequested"]),
  recipients: (e) => participants(e, { includeReviewers: false }),
  priority: toEveryone,
  closesOn: [closesWithDraft],
  stillNews: ({ actorId, live }) =>
    isInReviewCycle(live.status) &&
    (actorId === null ||
      !live.verdicts ||
      live.verdicts.some(
        (v) => v.userId === actorId && !(v.stale && v.decision === "approved"),
      )),
  updatesOn: [
    {
      events: revisionEvents(["commentEdited", "commentDeleted"]),
      match: "note",
    },
  ],
  render: (e, entity, { actor }) => {
    const verb = verdictVerb(e, entity);
    return said({
      actor: actorName(actor),
      verb,
      entity,
      icon:
        verb === VERDICT_VERBS["changes-requested"] ? "plus-minus" : "check",
      detail: commentExcerpt(e),
    });
  },
  defaults: { "slack-dm": true, email: false },
});
