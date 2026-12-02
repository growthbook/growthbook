import type { Revision } from "shared/enterprise";

// RevisionModel's read migration. The review inbox also runs it on a projected
// read: a field read here must be in REVISION_INBOX_PROJECTION.
export function migrateRevision(legacyDoc: unknown): Revision {
  let doc = legacyDoc as Revision;
  // Clear the legacy synthetic `Revision N` title so it's treated as
  // uncustomized (the UI falls back to "Revision N" on its own).
  if (doc.title && doc.title === `Revision ${doc.version}`) {
    doc = { ...doc, title: undefined };
  }
  // Backfill verdict staleness for revisions written before the `stale` flag.
  // Only genuine multi-cycle legacy docs need it: a verdict predating the
  // latest cycle-start entry (review-requested / reopened) belongs to an
  // earlier cycle. New docs already carry the flag on demoted verdicts, and a
  // single-cycle doc has no prior cycle — both are skipped, so this never runs
  // on the normal read path.
  const reviews = doc.reviews ?? [];
  const cycleStarts = (doc.activityLog ?? [])
    .filter(
      (e) =>
        e.action === "review-requested" ||
        e.action === "reopened" ||
        e.action === "recalled",
    )
    .map((e) => e.dateCreated);
  const isLegacyMultiCycle =
    cycleStarts.length > 1 &&
    reviews.some((r) => r.decision !== "comment") &&
    reviews.every((r) => r.stale === undefined);
  if (isLegacyMultiCycle) {
    const cs = cycleStarts.reduce((a, b) => (b > a ? b : a));
    doc = {
      ...doc,
      reviews: reviews.map((r) =>
        r.decision !== "comment" && r.dateCreated < cs
          ? { ...r, stale: true }
          : r,
      ),
    };
  }
  return doc;
}
