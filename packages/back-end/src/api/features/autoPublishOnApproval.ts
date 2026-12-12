import { ExperimentRefRule } from "shared/validators";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { FeatureInterface } from "shared/types/feature";
import {
  holdsTargetingDestination,
  withStagedTargeting,
} from "shared/permissions";
import { FeatureRevisionInterface } from "shared/types/feature-revision";
import {
  filterEnvironmentsByFeature,
  getFeatureAutopublishOnApproval,
  getMatchingRules,
  getNewDraftExperimentsToPublish,
  autoMerge,
  liveRevisionFromFeature,
  fillRevisionFromFeature,
} from "shared/util";
import type { FeatureRule } from "shared/types/feature";
import {
  isScheduledPublishDue,
  isScheduledPublishPending,
} from "shared/enterprise";
import {
  getLiveAndBaseRevisionsForFeature,
  getMergeResultPublishEnvs,
} from "back-end/src/services/features";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";
import { getEnvironments } from "back-end/src/util/organization.util";
import { getContextForArmedPublisherInOrg } from "back-end/src/services/organizations";
import { dangerouslyGetExperimentsByIdsBypassPermission } from "back-end/src/models/ExperimentModel";
import {
  recordScheduledPublishFailure,
  parkScheduledPublish,
  setScheduledPublishNextAttempt,
  setAutoPublishOnApproval,
  getRevision,
} from "back-end/src/models/FeatureRevisionModel";
import {
  BadRequestError,
  SoftWarningError,
  isTerminalPublishError,
  getErrorMessage,
  TerminalPublishError,
} from "back-end/src/util/errors";
import { decideScheduledPublishOutcome } from "back-end/src/revisions/publishFailurePolicy";
import { dispatchFeatureRevisionEvent } from "back-end/src/services/featureRevisionEvents";
import { logger } from "back-end/src/util/logger";
import { collectRampTemplateMetricWarnings } from "back-end/src/services/featurePublishGates";
import { publishFeatureRevision } from "./postFeatureRevisionPublish";

export async function canEnableFeatureAutoPublishOnApproval(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  // The draft being armed. Auto-publish commits a future publish, and a draft that
  // moves projects lands in the DESTINATION — so arming needs authority there too.
  revision?: FeatureRevisionInterface | { metadata?: { project?: string } },
): Promise<boolean> {
  if (!context.hasPremiumFeature("require-approvals")) return false;
  if (
    !getFeatureAutopublishOnApproval(
      context.org.settings?.requireReviews,
      feature,
    )
  ) {
    return false;
  }

  // Delegates to the shared arming check so the source and destination rule is
  // stated once.
  return (
    (await canPublishFeatureRevision(context, feature, revision)) &&
    (await armsTargeting(context, feature, revision))
  );
}

// Arming commits a future landing into whatever the draft newly targets, so it
// takes the targeting atom now. Cancelling and disarming do not: a schedule
// must stay cancellable after a project opts out or the atom is revoked.
async function armsTargeting(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision?: FeatureRevisionInterface | { metadata?: { project?: string } },
): Promise<boolean> {
  return holdsTargetingDestination({
    permissions: context.permissions,
    existing: feature,
    proposed: withStagedTargeting(feature, revision?.metadata),
    optedOut: await context.getTargetingOptOutProjectIds(),
  });
}

/** Disarming requires publish authority, but not scheduling eligibility. */
export async function canDisarmFeatureAutoPublishOnApproval(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision?: FeatureRevisionInterface | { metadata?: { project?: string } },
): Promise<boolean> {
  return canPublishFeatureRevision(context, feature, revision);
}

// Validate a client-supplied schedule date. null/undefined means "no schedule";
// any value must be a valid future date.
export function parseScheduledPublishDate(
  value: string | null | undefined,
): Date | null {
  if (value === null || value === undefined) return null;
  const date = new Date(value);
  if (isNaN(date.getTime())) {
    throw new BadRequestError("Invalid scheduledPublishAt date");
  }
  if (date.getTime() <= Date.now()) {
    throw new BadRequestError("scheduledPublishAt must be in the future");
  }
  return date;
}

/**
 * The environments an arming decision is judged over: the ones the PUBLISH this
 * arm commits to will touch.
 *
 * Computed the way the PUBLISH computes it (`getMergeResultPublishEnvs`), not the
 * review-side `getDraftAffectedEnvironments`. The two disagree on metadata, holdout
 * and ramp reach, and a disagreement here answers the permission question against
 * the wrong footprint — a publisher limited to `dev` could publish a dev-only change
 * directly but not arm the same one.
 *
 * Falls back to the full serving scope whenever the merge can't be computed.
 * Failing closed here means requiring MORE authority, never less.
 */
async function armingEnvironments(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision?: FeatureRevisionInterface | { metadata?: { project?: string } },
): Promise<string[]> {
  const servingIds = filterEnvironmentsByFeature(
    getEnvironments(context.org),
    feature,
  ).map((e) => e.id);

  const draft = revision as FeatureRevisionInterface | undefined;
  if (!draft?.version) return servingIds;

  try {
    const { live, base } = await getLiveAndBaseRevisionsForFeature({
      context,
      feature,
      revision: draft,
    });
    // No drift repair: arming is a read-only decision and must not write to reach
    // it. A drifted live simply falls back to the broader scope below.
    const merged = autoMerge(
      liveRevisionFromFeature(live, feature),
      fillRevisionFromFeature(base, feature),
      draft,
      servingIds,
      {},
    );
    if (!merged.success) return servingIds;
    return await getMergeResultPublishEnvs({
      context,
      feature,
      filledLiveRules: { ...live, ...liveRevisionFromFeature(live, feature) }
        .rules as FeatureRule[],
      result: merged.result,
      environmentIds: servingIds,
      rampActions: draft.rampActions,
    });
  } catch {
    return servingIds;
  }
}

// Publish authority over the environments this revision changes. Anyone with it
// can cancel (or take over) a pending schedule.
export async function canPublishFeatureRevision(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  // The revision being armed, when there is one. A draft that moves projects lands
  // in the DESTINATION, so arming a schedule for it commits a future publish there —
  // judging the live feature's scope alone let someone arm a publish they cannot
  // perform, which then failed on every poller tick until it gave up.
  revision?:
    | FeatureRevisionInterface
    | {
        metadata?: {
          project?: string;
          targetingAllProjects?: boolean;
          targetingProjects?: string[];
        };
      },
): Promise<boolean> {
  const environmentIds = await armingEnvironments(context, feature, revision);
  if (!context.permissions.canPublishFeature(feature, environmentIds)) {
    return false;
  }
  const destination = revision?.metadata?.project;
  if (destination === undefined || destination === (feature.project ?? "")) {
    return true;
  }
  return context.permissions.canPublishFeature(
    { ...feature, project: destination },
    environmentIds,
  );
}

// Whether the caller may arm a date-based publish. Needs publish authority plus
// the premium feature (canceling needs neither, so a lapsed license can disarm).
export async function canScheduleFeaturePublish(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision?: FeatureRevisionInterface | { metadata?: { project?: string } },
): Promise<boolean> {
  if (!context.hasPremiumFeature("scheduled-revisions")) return false;
  return (
    (await canPublishFeatureRevision(context, feature, revision)) &&
    (await armsTargeting(context, feature, revision))
  );
}

// Includes experiments the caller can't read: a guard that missed them would
// let the rule land.
export async function draftExperimentsLaunchedBy(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
): Promise<ExperimentInterfaceStringDates[]> {
  const allEnvironments = getEnvironments(context.org);
  const environments = filterEnvironmentsByFeature(allEnvironments, feature);
  const environmentIds = environments.map((e) => e.id);
  const experimentIds = [
    ...new Set(
      getMatchingRules(
        feature,
        (rule) => rule.type === "experiment-ref",
        environmentIds,
        revision,
      ).map((result) => (result.rule as ExperimentRefRule).experimentId),
    ),
  ];
  if (experimentIds.length === 0) return [];

  const experiments = await dangerouslyGetExperimentsByIdsBypassPermission(
    context.org.id,
    experimentIds,
  );
  const experimentsMap = new Map<string, ExperimentInterfaceStringDates>(
    experiments.map((exp) => [
      exp.id,
      exp as unknown as ExperimentInterfaceStringDates,
    ]),
  );
  return getNewDraftExperimentsToPublish({
    feature,
    revision,
    environments,
    experimentsMap,
  });
}

// Names the experiments only when the caller can read every one.
const launchRefusal = (
  context: ReqContext | ApiReqContext,
  experiments: ExperimentInterfaceStringDates[],
) => {
  const subject = experiments.every((exp) =>
    context.permissions.canReadSingleProjectResource(exp.project),
  )
    ? `draft experiment ${experiments.map((exp) => `"${exp.name}"`).join(", ")}`
    : "a draft experiment";
  return `This draft's rules belong to ${subject}, which a scheduled or auto publish can't start. Schedule the experiment's start instead, which publishes its launch draft.`;
};

// An armed publish never starts the experiments its rules belong to; those
// drafts are armed through the experiment's own scheduled start instead. Its
// warnings are acknowledged here too, since the fire can't ask anyone.
export async function assertArmable(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
): Promise<void> {
  const experiments = await draftExperimentsLaunchedBy(
    context,
    feature,
    revision,
  );
  if (experiments.length) {
    throw new BadRequestError(launchRefusal(context, experiments));
  }
  const templateWarnings = await collectRampTemplateMetricWarnings(
    context,
    feature,
    revision,
    revision.rules ?? feature.rules ?? [],
  );
  if (templateWarnings.length && !context.ignoreWarnings) {
    throw new SoftWarningError(templateWarnings.join(" "), templateWarnings);
  }
}

// The dashboard user id an armed publish will run as: the explicit arming user
// (autoPublishEnabledBy at fire time, or the current actor at arm time), else
// the draft's author — but only when that author is a dashboard user. API-key
// and system event users can carry an `id` that is NOT a resolvable user, so
// they return null (the publish can't run with their authority).
export function resolveArmedPublisherId(
  revision: Pick<
    FeatureRevisionInterface,
    "autoPublishEnabledBy" | "createdBy"
  >,
  armingUserId: string | null,
): string | null {
  const candidate = armingUserId ?? revision.autoPublishEnabledBy ?? null;
  if (candidate) return candidate;
  return revision.createdBy?.type === "dashboard"
    ? revision.createdBy.id
    : null;
}

// Resolve the context an armed publish runs with: whoever armed it
// (autoPublishEnabledBy), falling back to the draft author when that's absent.
async function getArmedPublishContext(
  context: ReqContext | ApiReqContext,
  revision: FeatureRevisionInterface,
): Promise<ReqContext | ApiReqContext | null> {
  const enablerId = resolveArmedPublisherId(revision, null);
  if (!enablerId) return null;
  try {
    return await getContextForArmedPublisherInOrg(context.org, enablerId);
  } catch {
    return null;
  }
}

// Run the pre-launch checklist gate with the armer's authority, then publish.
// Throws on a failed gate so the caller can decide whether to hold or leave
// approved.
async function publishArmedRevision(
  enablerContext: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  mayForceMerge: boolean,
): Promise<FeatureRevisionInterface> {
  // Arming refused this, so the draft gained the rule since. No bypass lands it:
  // the experiment would be left unstarted.
  const launches = await draftExperimentsLaunchedBy(
    enablerContext,
    feature,
    revision,
  );
  if (launches.length) {
    throw new TerminalPublishError(launchRefusal(enablerContext, launches));
  }

  // Concurrency note: this shared path can be entered by the poller, by
  // auto-on-approval, and by a manual publish at nearly the same instant.
  // publishFeatureRevision re-fetches and rejects an already-published revision,
  // so in practice the loser throws and is caught upstream. Accepted residual: a
  // sub-second cross-path overlap before either commits could double-fire publish
  // side effects; not guarded with an atomic claim to avoid reworking the shared
  // publish core, and the window requires a coincident trigger at the exact tick.
  const { revision: published } = await publishFeatureRevision(
    {
      context: enablerContext,
      organization: enablerContext.org,
      audit: enablerContext.auditLog.bind(enablerContext),
      params: { id: feature.id, version: revision.version },
      // Only honored for armers who can bypass approvals (force-merge a stale draft).
      body: { comment: "", ignoreWarnings: mayForceMerge },
    },
    false,
  );
  return published;
}

// Whether an armed publish may force-merge past rebase governance at fire time.
// Requires BOTH the persisted admin-bypass intent on the schedule AND that the
// armer still holds bypass permission. Gating on the armer's role alone would
// force-publish a stale approval for an ordinary (non-bypass) schedule whenever
// the armer happens to be an admin — see governance handling in
// publishFeatureRevision.
function scheduledPublishMayForceMerge(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
): boolean {
  return (
    !!revision.scheduledPublishBypassApproval &&
    context.permissions.canBypassFlagApprovalChecks(feature, "feature")
  );
}

export async function maybeAutoPublishFeatureRevision(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
): Promise<FeatureRevisionInterface> {
  if (!revision.autoPublishOnApproval) return revision;
  if (revision.status !== "approved") return revision;

  // A future-dated schedule defers to the Agenda poller; publish on approval only
  // when there's no date (or it's already due).
  if (isScheduledPublishPending(revision) && !isScheduledPublishDue(revision)) {
    return revision;
  }

  const enablerContext = await getArmedPublishContext(context, revision);
  if (!enablerContext) {
    logger.warn(
      { featureId: feature.id, version: revision.version },
      "auto-publish-on-approval skipped: enabling user could not be resolved; revision left approved",
    );
    // Returning quietly let "approve and publish" report success having only
    // approved — the same hole the generic twin closed. The approval itself
    // stands; the caller has to learn the publish did not run, or nobody goes
    // back for it. Permanent and actionable, unlike the transient failures below,
    // which stay approved for a manual publish.
    throw new BadRequestError(
      "Approved, but the publish did not run: the user who armed auto-publish is no longer a member of this organization. Publish it directly.",
    );
  }

  try {
    return await publishArmedRevision(
      enablerContext,
      feature,
      revision,
      scheduledPublishMayForceMerge(enablerContext, feature, revision),
    );
  } catch (e) {
    logger.error(
      e,
      `auto-publish-on-approval failed for feature ${feature.id} revision ${revision.version}; left approved for manual publish`,
    );
    // Notify on terminal failure (no poller retry loop here); transient failures
    // stay approved for a manual publish. Features currently have no terminal
    // publish error, so this branch is defensive — kept consistent with the
    // generic twin, which disarms before notifying so a later trigger
    // (re-approval, undo, rebase) can't re-run the doomed publish.
    if (isTerminalPublishError(e)) {
      try {
        await setAutoPublishOnApproval(revision, false, null);
      } catch {
        // best-effort — still fire the webhook below
      }
      await dispatchFeatureRevisionEvent(
        context,
        feature,
        revision,
        "revision.publishFailed",
        { failureReason: getErrorMessage(e), terminal: true, attempts: 1 },
      );
    }
    return revision;
  }
}

// Date-driven counterpart invoked by the Agenda poller once the target date has
// arrived. If the draft can't publish yet (not approved, stale, conflict) it
// holds and retries after a backoff, up to the attempt cap; a terminal failure
// (or exhausting the cap) parks the schedule and fires `revision.publishFailed`
// so a human is notified instead of it retrying silently forever.
async function handleScheduledPublishFailure(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  error: unknown,
): Promise<void> {
  const message = getErrorMessage(error);
  const attempts = await recordScheduledPublishFailure(revision, message);
  // Zero means the revision moved on — closed, or re-armed with a different schedule
  // — so this attempt is stale and must not report a failure for it.
  if (!attempts) return;
  const outcome = decideScheduledPublishOutcome({
    error,
    attempts,
    now: new Date(),
  });

  if (outcome.action === "retry") {
    await setScheduledPublishNextAttempt(revision, outcome.nextAttemptAt);
    logger.info(
      {
        featureId: feature.id,
        version: revision.version,
        attempts,
        nextAttemptAt: outcome.nextAttemptAt,
      },
      `scheduled-publish held (retry after backoff): ${message}`,
    );
    return;
  }

  const terminal = outcome.classification === "terminal";
  const parked = await parkScheduledPublish(revision);
  // A no-op park means the revision moved on — a concurrent publish succeeded, or the
  // schedule was replaced — so this attempt's failure is not this revision's outcome.
  if (!parked) return;
  logger.error(
    { featureId: feature.id, version: revision.version, attempts, terminal },
    `scheduled-publish gave up (${terminal ? "terminal failure" : "max attempts reached"}): ${message}`,
  );
  // The PARKED revision, re-read. Parking clears the schedule and disarms
  // auto-publish, so the pre-image describes a revision that is still armed and
  // still scheduled — the opposite of what this event reports. A subscriber
  // mirroring state from the payload would put the schedule back.
  const afterPark =
    (await getRevision({
      context,
      organization: revision.organization,
      featureId: feature.id,
      feature,
      version: revision.version,
    })) ?? revision;
  await dispatchFeatureRevisionEvent(
    context,
    feature,
    afterPark,
    "revision.publishFailed",
    { failureReason: message, terminal, attempts },
  );
}

export async function maybePublishScheduledRevision(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
): Promise<FeatureRevisionInterface> {
  if (!isScheduledPublishDue(revision)) return revision;

  // Respect the backoff window between transient retries.
  if (
    revision.scheduledPublishNextAttemptAt &&
    revision.scheduledPublishNextAttemptAt > new Date()
  ) {
    return revision;
  }

  const enablerContext = await getArmedPublishContext(context, revision);
  if (!enablerContext) {
    // Transient: the arming user may resolve on a later tick.
    await handleScheduledPublishFailure(
      context,
      feature,
      revision,
      new Error("enabling user could not be resolved"),
    );
    return revision;
  }

  try {
    return await publishArmedRevision(
      enablerContext,
      feature,
      revision,
      scheduledPublishMayForceMerge(enablerContext, feature, revision),
    );
  } catch (e) {
    await handleScheduledPublishFailure(context, feature, revision, e);
    return revision;
  }
}
