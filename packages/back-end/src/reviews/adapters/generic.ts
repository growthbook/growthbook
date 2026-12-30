import {
  entityProjects,
  normalizeProposedChanges,
  verdictsFromRevisionReviews,
  type Revision,
} from "shared/enterprise";
import type { Context } from "back-end/src/models/BaseModel";
import { getAdapter } from "back-end/src/revisions";
import type { EntityRevisionAdapter } from "back-end/src/revisions/EntityRevisionAdapter";
import { isRevisionDiverged, landedTarget } from "back-end/src/revisions/util";
import {
  canPublishRevisionChange,
  revisionApprovalsCoverChange,
  revisionRequiredApproverTeams,
} from "back-end/src/revisions/revisionActions";
import { getEnvironmentIdsFromOrg } from "back-end/src/util/organization.util";
import { patchChangeSet, type ChangeSet } from "back-end/src/reviews/changeSet";
import {
  genericDraftEnvironments,
  liveTargetSummary,
} from "back-end/src/reviews/footprint";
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

export function genericReviewChangeSet(
  adapter: EntityRevisionAdapter,
  revision: Revision,
  live: Record<string, unknown> | null,
): ChangeSet {
  const onLive = openOnLive(revision, live);
  const shown =
    (onLive && landedTarget(adapter, revision, onLive)) || revision.target;
  return patchChangeSet(
    shown.snapshot as Record<string, unknown>,
    normalizeProposedChanges(shown.proposedChanges),
  );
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
  const [coverage, merged, baseVersion, rights] = await Promise.all([
    revisionApprovalsCoverChange(context, revision),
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
  const required = revisionRequiredApproverTeams(context, revision, coverage);
  const requiresReview = adapter.isApprovalRequiredForRevision
    ? adapter.isApprovalRequiredForRevision(context, revision)
    : adapter.isApprovalRequired(context);
  const verdictDates = new Map(
    (revision.reviews ?? []).map((r) => [r.userId, r.dateCreated]),
  );

  return {
    versions: {
      draft: revision.version ?? null,
      base: baseVersion || null,
      live: null,
    },
    contributors: revision.contributors ?? [],
    verdicts: verdictsFromRevisionReviews(revision.reviews).map((v) => ({
      ...v,
      dateCreated: verdictDates.get(v.userId) ?? null,
    })),
    comments: revisionComments(revision),
    publish: {
      requiresReview,
      satisfied:
        !requiresReview ||
        (revision.status === "approved" &&
          coverage.hasCoveringApproval &&
          required.satisfied),
      unmet: required.unmet,
    },
    divergence:
      revision.status !== "merged" && live
        ? isRevisionDiverged(adapter, snapshot, live)
        : false,
    liveNow: {
      version: merged?.version ?? null,
      dateUpdated:
        live && live.dateUpdated instanceof Date ? live.dateUpdated : null,
      publishedById: merged?.resolution?.userId || null,
      datePublished: merged?.resolution?.dateCreated ?? null,
      defaultValue: null,
      environments: [],
      summary: liveTargetSummary(live),
    },
    changes: genericReviewChangeSet(adapter, revision, live),
    ruleIds: [],
    description: revision.comment ?? "",
    dateCreated: revision.dateCreated,
    schedule: reviewSchedule(revision),
    projectId:
      stringField(live ?? snapshot, "project") ??
      entityProjects(revision.target.snapshot)[0] ??
      null,
    // Open, measured on live, as the publish endpoint measures it.
    environments: genericDraftEnvironments(
      revision.target.type,
      openOnLive(revision, live) ?? snapshot,
      revision.target.proposedChanges,
      getEnvironmentIdsFromOrg(context.org),
    ),
    rights,
    policyTeamIds: requiredApproverTeamIds(
      genericPolicyRules(context, revision),
    ),
    canPublish,
    canBypassApproval: adapter.canBypassApproval(context, live ?? snapshot),
  };
}
