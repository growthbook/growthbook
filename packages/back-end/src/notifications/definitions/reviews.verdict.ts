import {
  defineNotification,
  revisionEvents,
} from "back-end/src/notifications/define";
import type { Hydrated, RevisionEvent } from "back-end/src/notifications/types";
import {
  actorName,
  closesWithDraft,
  commentExcerpt,
  participants,
  said,
} from "./reviews.shared";

const VERDICT_VERBS = {
  approved: "approved",
  "changes-requested": "requested changes on",
} as const;

// An edit of the note does not carry the verdict; the reviewer's latest
// verdict on the draft does.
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

// Tells the author and contributors, one row per draft: a later verdict folds
// in and shows its own note, and an edit of the note it shows updates it. The
// reviewer's ask is closed by reviews.requested.
export const reviewVerdict = defineNotification({
  type: "reviews.verdict",
  kind: "info",
  on: revisionEvents(["approved", "changesRequested"]),
  recipients: (e) => participants(e, { includeReviewers: false }),
  closesOn: [closesWithDraft],
  updatesOn: [{ events: revisionEvents(["commentEdited"]), match: "note" }],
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
