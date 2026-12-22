import {
  environmentsReachedByDraft,
  fillRevisionFromFeature,
  liveRevisionFromFeature,
} from "shared/util";
import { verdictsFromFeatureReviews } from "shared/enterprise";
import { eventUserIdentity, reviewAnchorSchema } from "shared/validators";
import type { FeatureInterface } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { Context } from "back-end/src/models/BaseModel";
import { getEnvironments } from "back-end/src/util/organization.util";
import {
  getLiveAndBaseRevisionsForFeature,
  getLiveRevisionForFeature,
} from "back-end/src/services/features";
import { assessRevisionApproval } from "back-end/src/services/featurePublishGates";
import { holdsFeaturePublishAuthority } from "back-end/src/revisions/featureDraftAuthority";
import {
  featureChangeSet,
  featureReviewSides,
} from "back-end/src/reviews/changeSet";
import { featureDraftEnvironments } from "back-end/src/reviews/footprint";
import { featureReviewRights } from "back-end/src/reviews/rights";
import { featurePolicyRules } from "back-end/src/reviews/requestedReviewers";
import { requiredApproverTeamIds } from "back-end/src/reviews/targets";
import {
  isResolvedChangeRequest,
  logPayload,
} from "back-end/src/models/featureRevisionLogValue";
import { isCommentDeletedLogEntry } from "back-end/src/reviews/commentRemoval";
import {
  reviewSchedule,
  type EngineReview,
  type RawComment,
  deletedComment,
} from "back-end/src/reviews/view";

const COMMENT_ACTIONS: Record<string, RawComment["decision"]> = {
  Comment: "comment",
  Approved: "approve",
  "Requested Changes": "request-changes",
};

export function featureLogComment(entry: {
  id: string;
  action: string;
  value: string;
  user: FeatureRevisionInterface["createdBy"];
  dateCreated: Date;
  anchor?: unknown;
  deleted?: boolean;
}): RawComment | null {
  if (entry.deleted || isCommentDeletedLogEntry(entry)) {
    return deletedComment(entry);
  }
  const decision = COMMENT_ACTIONS[entry.action];
  if (!decision) return null;
  const payload = logPayload(entry.value);
  const text = typeof payload.comment === "string" ? payload.comment : "";
  if (decision === "comment" && !text) return null;
  const anchor = reviewAnchorSchema.safeParse(entry.anchor);
  return {
    id: entry.id,
    authorId: eventUserIdentity(entry.user),
    text,
    dateCreated: entry.dateCreated,
    anchor: anchor.success ? anchor.data : null,
    decision,
    resolved: isResolvedChangeRequest(entry),
    deleted: false,
  };
}

const isOpen = (revision: FeatureRevisionInterface) =>
  revision.status !== "published" && revision.status !== "discarded";

async function featureReviewBases(
  context: Context,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
) {
  // The first revision has nothing before it: it is its own base.
  const { live, base } =
    revision.baseVersion > 0
      ? await getLiveAndBaseRevisionsForFeature({
          context,
          feature,
          revision,
          missingBaseIsSelf: !isOpen(revision),
        })
      : {
          live: await getLiveRevisionForFeature(context, feature),
          base: revision,
        };
  const filledLive = { ...live, ...liveRevisionFromFeature(live, feature) };
  const approval = await assessRevisionApproval({
    context,
    feature,
    revision,
    effectiveRevision: { ...filledLive, ...revision },
    filledLive,
    base,
  });
  return { live, base, filledLive, approval };
}

export async function featureApprovalSatisfied(
  context: Context,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
): Promise<boolean> {
  return (await featureReviewBases(context, feature, revision)).approval
    .satisfied;
}

export async function featureEngineReview(
  context: Context,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
): Promise<EngineReview> {
  const open = isOpen(revision);
  const [{ live, base, filledLive, approval }, logs] = await Promise.all([
    featureReviewBases(context, feature, revision),
    context.models.featureRevisionLogs.getAllByFeatureIdAndVersion({
      featureId: feature.id,
      version: revision.version,
    }),
  ]);
  const verdictDates = new Map(
    (revision.reviews ?? []).map((r) => [r.userId, r.timestamp]),
  );
  const environmentIds = environmentsReachedByDraft(
    getEnvironments(context.org),
    feature,
    revision,
  ).map((e) => e.id);
  const sides = featureReviewSides(
    revision.status,
    filledLive,
    fillRevisionFromFeature(base, feature),
    revision,
    environmentIds,
  );
  const environments = featureDraftEnvironments(
    feature,
    open ? sides.after : revision,
    environmentIds,
  );
  const [canPublish, rights] = await Promise.all([
    context.getTargetingOptOutProjectIds().then((optedOut) =>
      holdsFeaturePublishAuthority({
        context,
        feature,
        environments,
        optedOut,
      }),
    ),
    featureReviewRights(context, feature, revision, { live, base }),
  ]);

  const changes = featureChangeSet(sides.before, sides.after);
  return {
    versions: {
      draft: revision.version,
      base: revision.baseVersion,
      live: feature.version,
    },
    contributors: revision.contributors ?? [],
    verdicts: verdictsFromFeatureReviews(revision.reviews).map((v) => ({
      ...v,
      dateCreated: verdictDates.get(v.userId) ?? null,
    })),
    comments: logs
      .map((l) => featureLogComment(l))
      .filter((c): c is RawComment => c !== null)
      .sort((a, b) => a.dateCreated.getTime() - b.dateCreated.getTime()),
    publish: {
      requiresReview: approval.requiresReview,
      satisfied: approval.satisfied,
    },
    divergence:
      revision.status !== "published" &&
      revision.baseVersion !== feature.version,
    changes,
    // A removed rule is still commented on, on the side it is removed from.
    ruleIds: [
      ...new Set([
        ...(revision.rules ?? []).map((r) => r.id),
        ...changes.rules.map((r) => r.ruleId),
      ]),
    ],
    description: revision.comment ?? "",
    dateCreated: revision.dateCreated ?? null,
    schedule: reviewSchedule(revision),
    projectId: feature.project || null,
    rights,
    policyTeamIds: requiredApproverTeamIds(
      featurePolicyRules(context, feature, revision, live),
    ),
    canPublish,
    canBypassApproval: context.permissions.canBypassFlagApprovalChecks(
      feature,
      "feature",
    ),
  };
}
