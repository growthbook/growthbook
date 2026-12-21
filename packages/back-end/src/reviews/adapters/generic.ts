import {
  entityProjects,
  normalizeProposedChanges,
  verdictsFromRevisionReviews,
  type Revision,
} from "shared/enterprise";
import type { Context } from "back-end/src/models/BaseModel";
import { getAdapter } from "back-end/src/revisions";
import { scrubTargetForViewer } from "back-end/src/revisions/scrub";
import type { EntityRevisionAdapter } from "back-end/src/revisions/EntityRevisionAdapter";
import { isRevisionDiverged, landedTarget } from "back-end/src/revisions/util";
import {
  canPublishRevisionChange,
  revisionApprovalsCoverChange,
  revisionRequiredApproverTeams,
} from "back-end/src/revisions/revisionActions";
import { patchChangeSet, type ChangeSet } from "back-end/src/reviews/changeSet";
import { genericReviewRights } from "back-end/src/reviews/rights";
import {
  genericPolicyRules,
  requiredApproverTeamIds,
} from "back-end/src/reviews/targets";
import {
  reviewSchedule,
  type EngineReview,
  type RawComment,
  deletedComment,
} from "back-end/src/reviews/view";

function stringField(entity: Record<string, unknown> | null, field: string) {
  const value = entity?.[field];
  return typeof value === "string" && value ? value : null;
}

export function revisionComments(revision: Revision): RawComment[] {
  return (
    (revision.reviews ?? [])
      // A verdict is a thread of its own, said or not: it takes replies.
      .filter((r) => !!r.comment || r.deleted || r.decision !== "comment")
      .map((r) =>
        r.deleted
          ? deletedComment(r)
          : {
              id: r.id,
              authorId: r.userId || null,
              text: r.comment ?? "",
              dateCreated: r.dateCreated,
              anchor: r.anchor ?? null,
              decision: r.decision,
              resolved: !!r.resolved,
              deleted: false,
            },
      )
  );
}

// An open revision reads against live now, as publishing lands it; a merged
// one already records what landed, and a discarded one never lands.
function openOnLive(
  revision: Pick<Revision, "status">,
  live: Record<string, unknown> | null,
): Record<string, unknown> | null {
  return revision.status === "merged" || revision.status === "discarded"
    ? null
    : live;
}

export async function genericReviewChangeSet(
  context: Context,
  adapter: EntityRevisionAdapter,
  revision: Revision,
  live: Record<string, unknown> | null,
): Promise<ChangeSet> {
  const onLive = openOnLive(revision, live);
  const shown = await scrubTargetForViewer(context, {
    ...revision.target,
    ...(onLive && landedTarget(adapter, revision, onLive)),
  } as Revision["target"]);
  return patchChangeSet(
    shown.snapshot as Record<string, unknown>,
    normalizeProposedChanges(shown.proposedChanges),
  );
}

export async function genericPublishApproval(
  context: Context,
  revision: Revision,
): Promise<{ requiresReview: boolean; satisfied: boolean }> {
  const adapter = getAdapter(revision.target.type);
  const requiresReview = adapter.isApprovalRequiredForRevision
    ? adapter.isApprovalRequiredForRevision(context, revision)
    : adapter.isApprovalRequired(context);
  if (!requiresReview) return { requiresReview, satisfied: true };
  const coverage = await revisionApprovalsCoverChange(context, revision);
  return {
    requiresReview,
    satisfied:
      revision.status === "approved" &&
      coverage.hasCoveringApproval &&
      revisionRequiredApproverTeams(context, revision, coverage).satisfied,
  };
}

export async function genericEngineReview(
  context: Context,
  revision: Revision,
): Promise<EngineReview> {
  const adapter = getAdapter(revision.target.type);
  const snapshot = revision.target.snapshot as Record<string, unknown>;
  const live =
    ((await adapter.getModel(context)?.getById(revision.target.id)) as
      | Record<string, unknown>
      | null
      | undefined) ?? null;
  const [publish, merged, baseVersion, rights] = await Promise.all([
    genericPublishApproval(context, revision),
    context.models.revisions.getLatestMergedByTarget(
      revision.target.type,
      revision.target.id,
    ),
    context.models.revisions.getBaseVersion(revision),
    genericReviewRights(context, revision),
  ]);
  const canPublish = live
    ? await canPublishRevisionChange(context, revision, live)
    : false;

  return {
    versions: {
      draft: revision.version ?? null,
      base: baseVersion || null,
      live: merged?.version ?? null,
    },
    contributors: revision.contributors ?? [],
    verdicts: verdictsFromRevisionReviews(revision.reviews).map((v) => ({
      ...v,
      dateCreated: v.dateCreated ?? null,
    })),
    comments: revisionComments(revision),
    publish,
    divergence:
      revision.status !== "merged" && live
        ? isRevisionDiverged(adapter, snapshot, live)
        : false,
    changes: await genericReviewChangeSet(context, adapter, revision, live),
    ruleIds: [],
    description: revision.comment ?? "",
    dateCreated: revision.dateCreated,
    schedule: reviewSchedule(revision),
    projectId:
      stringField(live ?? snapshot, "project") ??
      entityProjects(revision.target.snapshot)[0] ??
      null,
    rights,
    policyTeamIds: requiredApproverTeamIds(
      genericPolicyRules(context, revision),
    ),
    canPublish,
    canBypassApproval: adapter.canBypassApproval(context, live ?? snapshot),
  };
}
