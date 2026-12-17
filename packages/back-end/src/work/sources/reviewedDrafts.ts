import type { NotificationEntity } from "shared/validators";
import { getReviewedFeatureDraftsOf } from "back-end/src/models/FeatureRevisionModel";
import { refKey } from "back-end/src/notifications/entities";
import { hydrateRefs, rowContext } from "back-end/src/notifications/hydrate";
import { getFactory } from "back-end/src/notifications/registry";
import { workKey, type WorkSource } from "back-end/src/work/types";

const TYPE = "drafts.reviewed";

// A draft I wrote or edited that came back from review: someone requested
// changes, or it's approved and nothing is set to publish it.
export const reviewedDraftsSource: WorkSource = {
  type: TYPE,
  standsFor: ["reviews.verdict"],
  async list(ctx, limit) {
    const { userId } = ctx;
    if (!userId) return [];
    const dismissed =
      await ctx.models.notificationBadgeStates.getMyDismissedWork();
    // Dismissed ones are dropped below, and shouldn't crowd out the rest.
    const most = limit + dismissed.size;
    const [features, generic] = await Promise.all([
      getReviewedFeatureDraftsOf(ctx.org.id, userId, most),
      ctx.models.revisions.dangerousGetReviewedDraftsOf(userId, most),
    ]);
    const drafts: { subject: NotificationEntity; dateUpdated: Date }[] = [
      ...features.map((r) => ({
        subject: {
          type: "feature" as const,
          id: r.featureId,
          version: r.version,
        },
        dateUpdated: r.dateUpdated,
      })),
      ...generic.map((r) => ({
        subject: { type: r.target.type, id: r.target.id, revisionId: r.id },
        dateUpdated: r.dateUpdated,
      })),
    ];
    const live = await hydrateRefs(
      ctx,
      drafts.map((d) => d.subject),
    );

    const found = drafts.flatMap(({ subject, dateUpdated }) => {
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
      const setAside = dismissed.get(workKey(TYPE, subject));
      if (setAside && setAside >= since) return [];
      return [{ subject, entity, approved, verdict, since }];
    });

    const people = await hydrateRefs(
      ctx,
      found.flatMap(({ verdict }) =>
        verdict ? [{ type: "user" as const, id: verdict.userId }] : [],
      ),
    );

    return found.map(({ subject, entity, approved, verdict, since }) => {
      const reviewer = verdict
        ? people.get(refKey({ type: "user", id: verdict.userId }))?.name || null
        : null;
      return {
        subject,
        recipient: { type: "user", userId },
        since,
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
    });
  },
  async dismiss(ctx, subject) {
    await ctx.models.notificationBadgeStates.dismissMyWork(
      workKey(TYPE, subject),
    );
    // Else the review would show up again as an update.
    await ctx.models.notifications.markReadAbout(subject, "reviews.verdict");
  },
};
