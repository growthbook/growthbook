import { getReviewedFeatureDraftsOf } from "back-end/src/models/FeatureRevisionModel";
import {
  featureDraftEntity,
  identityRef,
  refKey,
  revisionEntity,
} from "back-end/src/notifications/entities";
import { hydrateRefs, rowContext } from "back-end/src/notifications/hydrate";
import { getFactory } from "back-end/src/notifications/registry";
import { workKey, type WorkSource } from "back-end/src/work/types";
import { logger } from "back-end/src/util/logger";
import { reviewApprovalSatisfied } from "back-end/src/reviews/approvalSatisfied";

const TYPE = "drafts.reviewed";

export const reviewedDraftsSource: WorkSource = {
  type: TYPE,
  standsFor: ["reviews.verdict"],
  async list(ctx, limit, wantDismissed) {
    const { userId } = ctx;
    if (!userId) return [];
    const dismissed =
      await ctx.models.notificationBadgeStates.getMyDismissedWork();
    // Dismissed ones are dropped below and shouldn't crowd out the rest.
    const most = limit + dismissed.size;
    const [features, generic] = await Promise.all([
      getReviewedFeatureDraftsOf(ctx.org.id, userId, most),
      ctx.models.revisions.dangerousGetReviewedDraftsOf(userId, most),
    ]);
    const drafts = [
      ...features.map((r) => ({
        ...r,
        subject: featureDraftEntity(r),
        ref: {
          engine: "feature" as const,
          featureId: r.featureId,
          version: r.version,
        },
      })),
      ...generic.map((r) => ({
        ...r,
        subject: revisionEntity(r),
        ref: { engine: "generic" as const, id: r.id },
      })),
    ];
    const live = await hydrateRefs(
      ctx,
      drafts.map((d) => d.subject),
    );

    const listed = drafts.flatMap(({ subject, ref, dateUpdated }) => {
      const entity = live.get(refKey(subject));
      if (!entity?.exists || !entity.canView || entity.archived) return [];
      const approved = entity.status === "approved";
      if (!approved && entity.status !== "changes-requested") return [];
      const given = (entity.verdicts ?? [])
        .filter(
          (v) =>
            !v.stale &&
            v.decision === (approved ? "approved" : "changes-requested"),
        )
        .sort(
          (a, b) =>
            new Date(b.dateCreated ?? 0).getTime() -
            new Date(a.dateCreated ?? 0).getTime(),
        );
      // Changes only I requested are for the others to make.
      const verdict = approved
        ? given[0]
        : given.find((v) => v.userId !== userId);
      if (!approved && given.length && !verdict) return [];
      const since = new Date(verdict?.dateCreated ?? dateUpdated);
      const setAside = dismissed.get(workKey(TYPE, subject))?.at;
      const dismissedAt = setAside && setAside >= since ? setAside : null;
      if (!!dismissedAt !== wantDismissed) return [];
      return [{ subject, ref, entity, approved, verdict, since, dismissedAt }];
    });
    // One approval marks a draft approved, though required teams may still owe theirs.
    const ready = await Promise.all(
      listed.map(({ ref, approved }) =>
        approved
          ? reviewApprovalSatisfied(ctx, ref).catch((e) => {
              logger.error(e, "Could not check a reviewed draft's approvals");
              return false;
            })
          : true,
      ),
    );
    const found = listed.filter((_, i) => ready[i]);

    const people = await hydrateRefs(
      ctx,
      found.flatMap(({ verdict }) =>
        verdict ? [identityRef(verdict.userId)] : [],
      ),
    );

    return found.map(
      ({ subject, entity, approved, verdict, since, dismissedAt }) => {
        const reviewer = verdict
          ? people.get(refKey(identityRef(verdict.userId)))?.name || null
          : null;
        return {
          subject,
          recipient: { type: "user", userId },
          since,
          dismissedAt,
          acknowledged: false,
          severity: "action",
          icon: approved ? "rocket" : "plus-minus",
          sentence: {
            ...(approved
              ? {
                  actorName: null,
                  verb: "",
                  suffix: "is ready to publish",
                }
              : {
                  actorName: reviewer,
                  verb: reviewer
                    ? "requested changes on"
                    : "Changes requested on",
                }),
            objectName: entity.name,
            title: entity.title ?? null,
          },
          context: rowContext(subject, entity),
          path: getFactory(subject.type)?.route(subject, null, entity) ?? null,
        };
      },
    );
  },
  async dismiss(ctx, { subject }) {
    await ctx.models.notificationBadgeStates.dismissMyWork(
      workKey(TYPE, subject),
    );
    // Else the review would show up again as an update.
    await ctx.models.notifications.markReadAbout(subject, "reviews.verdict");
  },
  async restore(ctx, { subject }) {
    await ctx.models.notificationBadgeStates.restoreMyWork(
      workKey(TYPE, subject),
    );
  },
};
