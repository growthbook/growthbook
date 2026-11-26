import {
  entityProjects,
  normalizeProposedChanges,
  verdictsFromRevisionReviews,
  type Revision,
} from "shared/enterprise";
import type { Context } from "back-end/src/models/BaseModel";
import { getAdapter } from "back-end/src/revisions";
import { isRevisionDiverged } from "back-end/src/revisions/util";
import {
  canCommentOnRevision,
  canPublishRevisionChange,
  revisionApprovalsCoverChange,
  revisionRequiredApproverTeams,
} from "back-end/src/revisions/revisionActions";
import { getEnvironmentIdsFromOrg } from "back-end/src/util/organization.util";
import { patchChangeSet } from "back-end/src/reviews/changeSet";
import {
  genericDraftEnvironments,
  liveTargetSummary,
} from "back-end/src/reviews/footprint";
import {
  reviewSchedule,
  type EngineReview,
  type RawComment,
} from "back-end/src/reviews/view";

function stringField(entity: Record<string, unknown> | null, field: string) {
  const value = entity?.[field];
  return typeof value === "string" && value ? value : null;
}

export function revisionComments(revision: Revision): RawComment[] {
  return (revision.reviews ?? [])
    .filter((r) => !!r.comment)
    .map((r) => ({
      id: r.id,
      authorId: r.userId || null,
      text: r.comment ?? "",
      dateCreated: r.dateCreated,
      anchor: r.anchor ?? null,
      decision: r.decision,
    }));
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
  const [coverage, merged, baseVersion] = await Promise.all([
    revisionApprovalsCoverChange(context, revision),
    context.models.revisions.getLatestMergedByTarget(
      revision.target.type,
      revision.target.id,
    ),
    context.models.revisions.getBaseVersion(revision),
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
    changes: patchChangeSet(
      snapshot,
      normalizeProposedChanges(revision.target.proposedChanges),
    ),
    ruleIds: [],
    description: revision.comment ?? "",
    dateCreated: revision.dateCreated,
    schedule: reviewSchedule(revision),
    projectId:
      stringField(live ?? snapshot, "project") ??
      entityProjects(revision.target.snapshot)[0] ??
      null,
    owner: stringField(live ?? snapshot, "owner"),
    environments: genericDraftEnvironments(
      revision.target.type,
      snapshot,
      revision.target.proposedChanges,
      getEnvironmentIdsFromOrg(context.org),
    ),
    canPublish,
    canBypassApproval: adapter.canBypassApproval(context, live ?? snapshot),
    canReview: adapter.canReview
      ? adapter.canReview(context, snapshot)
      : adapter.canUpdate(context, snapshot),
    canComment: canCommentOnRevision(revision.target.type, context, snapshot),
  };
}
