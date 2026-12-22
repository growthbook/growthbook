import { FeatureInterface } from "shared/types/feature";
import { FeatureRevisionInterface } from "shared/types/feature-revision";
import {
  Changeset,
  ExperimentInterface,
  ExperimentInterfaceStringDates,
} from "shared/types/experiment";
import {
  ACTIVE_DRAFT_STATUSES,
  ExperimentRefRule,
  RevisionExperimentAction,
} from "shared/validators";
import { AuditInterfaceInput } from "shared/types/audit";
import {
  autoMerge,
  fillRevisionFromFeature,
  getAffectedEnvsForExperiment,
  getMatchingRules,
  getNewDraftExperimentsToPublish,
  liveRevisionFromFeature,
  mergeResultHasChanges,
  naiveFlattenV1Rules,
} from "shared/util";
import { getValidDate } from "shared/dates";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";
import { getEnvironments } from "back-end/src/util/organization.util";
import {
  dangerouslyGetExperimentsByIdsBypassPermission,
  getExperimentById,
  updateExperiment,
} from "back-end/src/models/ExperimentModel";
import {
  getFeature,
  getFeaturesByIds,
  prevalidatePublishRevision,
} from "back-end/src/models/FeatureModel";
import {
  getRevision,
  RevisionContentChangedError,
  updateRevision,
} from "back-end/src/models/FeatureRevisionModel";
import { recordRevisionUpdate } from "back-end/src/services/featureRevisionEvents";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";
import {
  assertCanPublishPendingFeatureDrafts,
  assertValidExperimentPhases,
} from "back-end/src/services/experiments";
import {
  formatPendingDraftFailureMessage,
  publishPendingFeatureDraftsForExperiment,
} from "back-end/src/services/experiment-feature";
import {
  approveScheduledExperimentStart,
  getStartChanges,
  planStartGates,
  scheduledStopOnStart,
  validateExperimentChange,
} from "back-end/src/services/experimentChanges/changeExperimentStatus";
import { StartGate } from "back-end/src/services/experimentChanges/startGates";
import {
  draftEnvironments,
  getLiveAndBaseRevisionsForFeature,
} from "back-end/src/services/features";
import { notifyStartOnPublishSkipped } from "back-end/src/services/experimentNotifications";
import { auditDetailsUpdate } from "back-end/src/services/audit";
import { logger } from "back-end/src/util/logger";

type Context = ReqContext | ApiReqContext;

type Skip = {
  experimentId: string;
  experiment: ExperimentInterface | null;
  reason: string;
  // A failure or missing permission, not a start that no longer applies.
  unhappy: boolean;
};

export type ExperimentStartPlan = {
  startNow: ExperimentInterface[];
  scheduled: ExperimentInterface[];
  skipped: Skip[];
  // How the plan judged their gates, to judge them again at the start.
  gates: { skipChecklist: string[]; bypassApproval: boolean };
};

export type ExperimentStartResult = {
  started: string[];
  scheduled: string[];
  skipped: { experimentId: string; reason: string }[];
};

export const NO_EXPERIMENT_STARTS: ExperimentStartPlan = {
  startNow: [],
  scheduled: [],
  skipped: [],
  gates: { skipChecklist: [], bypassApproval: false },
};

export function experimentStartIds(
  revision: Pick<FeatureRevisionInterface, "experimentActions">,
): string[] {
  return [
    ...new Set(
      (revision.experimentActions ?? [])
        .filter((a) => a.mode === "start")
        .map((a) => a.experimentId),
    ),
  ];
}

// Draft experiments whose rules this revision would put live, whether or not
// it starts them. Reads past permissions: a guard that missed one would let
// its rule land unseen.
export async function draftExperimentsLaunchedByRevision(
  context: Context,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
): Promise<ExperimentInterface[]> {
  const environments = draftEnvironments(context, feature, revision);
  const ids = [
    ...new Set(
      getMatchingRules(
        feature,
        (rule) => rule.type === "experiment-ref",
        environments.map((e) => e.id),
        revision,
      ).map((result) => (result.rule as ExperimentRefRule).experimentId),
    ),
  ];
  if (!ids.length) return [];
  const experiments = await dangerouslyGetExperimentsByIdsBypassPermission(
    context.org.id,
    ids,
  );
  const byId = new Map(experiments.map((exp) => [exp.id, exp]));
  return getNewDraftExperimentsToPublish({
    feature,
    revision,
    environments,
    experimentsMap: new Map(
      experiments.map((exp) => [
        exp.id,
        exp as unknown as ExperimentInterfaceStringDates,
      ]),
    ),
  }).flatMap((exp) => byId.get(exp.id) ?? []);
}

const futureStart = (experiment: ExperimentInterface): Date | null => {
  const startAt = experiment.statusUpdateSchedule?.startAt;
  if (!startAt) return null;
  const date = getValidDate(startAt);
  return date > new Date() ? date : null;
};

// Starting one with a start date approves that schedule, which reaches only
// its linked flags' environments; starting one now is judged over them all.
export async function canStartExperiment(
  context: Context,
  experiment: ExperimentInterface,
  changes: Changeset = {},
): Promise<boolean> {
  const environments = getAffectedEnvsForExperiment({
    experiment,
    orgEnvironments: getEnvironments(context.org),
    linkedFeatures: futureStart(experiment)
      ? await getFeaturesByIds(context, experiment.linkedFeatures || [])
      : undefined,
  });
  return (
    context.permissions.canUpdateExperiment(experiment, changes) &&
    (!environments.length ||
      context.permissions.canRunExperiment(experiment, environments))
  );
}

const publishingDraft = (
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
) => ({
  featureId: feature.id,
  rules: naiveFlattenV1Rules(revision.rules),
});

const checklistReason = (gate: StartGate) =>
  `Its launch checklist isn't finished: ${gate.messages[0]}`;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Never throws for one experiment: a start that can't be made is left out and the draft still publishes.
export async function planExperimentStarts(
  context: Context,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  {
    skipChecklist = false,
    bypassApproval = false,
  }: {
    // Starts past unfinished checklist items, as the draft may ask to itself.
    skipChecklist?: boolean;
    // For the experiments' other Feature Flag drafts, judged per flag.
    bypassApproval?: boolean;
  } = {},
): Promise<ExperimentStartPlan> {
  const ids = experimentStartIds(revision);
  if (!ids.length) return NO_EXPERIMENT_STARTS;

  const launched = new Map(
    (await draftExperimentsLaunchedByRevision(context, feature, revision)).map(
      (exp) => [exp.id, exp],
    ),
  );
  const checklistSkipped = new Set(
    (revision.experimentActions ?? [])
      .filter((a) => skipChecklist || a.skipChecklist)
      .map((a) => a.experimentId),
  );
  const plan: ExperimentStartPlan = {
    startNow: [],
    scheduled: [],
    skipped: [],
    gates: { skipChecklist: [...checklistSkipped], bypassApproval },
  };
  const environmentIds = draftEnvironments(context, feature, revision).map(
    (e) => e.id,
  );

  for (const experimentId of ids) {
    const experiment = launched.get(experimentId) ?? null;
    if (!experiment || !experiment.linkedFeatures?.includes(feature.id)) {
      plan.skipped.push({
        experimentId,
        experiment,
        reason: "It is no longer a draft this revision puts live",
        unhappy: false,
      });
      continue;
    }
    const skip = (reason: string) =>
      plan.skipped.push({ experimentId, experiment, reason, unhappy: true });

    try {
      const startAt = futureStart(experiment);
      const { blocking } = await planStartGates(context, experiment, {
        when: startAt ? "arm" : "now",
        skipChecklist: checklistSkipped.has(experimentId),
        bypassApproval,
        publishing: publishingDraft(feature, revision),
      });
      const gate = blocking.at(0);
      if (startAt) {
        if (!(await canStartExperiment(context, experiment))) {
          skip("The publisher can't approve its scheduled start");
          continue;
        }
        if (gate) {
          skip(checklistReason(gate));
          continue;
        }
        await assertCanPublishPendingFeatureDrafts(context, experiment);
        await validateExperimentChange({
          context,
          experiment,
          changes: {
            nextScheduledStatusUpdate: { type: "start", date: startAt },
          },
        });
        plan.scheduled.push(experiment);
        continue;
      }

      await checkedStartChanges(context, experiment);
      if (gate) {
        skip(checklistReason(gate));
        continue;
      }
      await assertOtherDraftsCanPublish(
        context,
        feature,
        experiment,
        environmentIds,
      );
      plan.startNow.push(experiment);
    } catch (e) {
      skip(message(e));
    }
  }
  return plan;
}

async function checkedStartChanges(
  context: Context,
  experiment: ExperimentInterface,
) {
  const changes = await getStartChanges(context, experiment);
  if (!(await canStartExperiment(context, experiment, changes))) {
    throw new Error("The publisher can't start it");
  }
  assertValidExperimentPhases(
    changes.phases ?? experiment.phases,
    experiment.phases,
    true,
  );
  await validateExperimentChange({ context, experiment, changes });
  return changes;
}

// Starting the experiment also publishes its other Feature Flags' drafts, so
// one that can't publish would leave the start half done.
async function assertOtherDraftsCanPublish(
  context: Context,
  feature: FeatureInterface,
  experiment: ExperimentInterface,
  environmentIds: string[],
) {
  const otherDrafts = (experiment.pendingFeatureDrafts ?? []).filter(
    (d) => d.featureId !== feature.id,
  );
  for (const { featureId, revisionVersion } of otherDrafts) {
    const otherFeature = await getFeature(context, featureId);
    if (!otherFeature) continue;
    const otherRevision = await getRevision({
      context,
      organization: otherFeature.organization,
      featureId: otherFeature.id,
      feature: otherFeature,
      version: revisionVersion,
    });
    if (
      !otherRevision ||
      otherRevision.status === "published" ||
      otherRevision.status === "discarded"
    )
      continue;
    const { live, base } = await getLiveAndBaseRevisionsForFeature({
      context,
      feature: otherFeature,
      revision: otherRevision,
    });
    const otherMerge = autoMerge(
      liveRevisionFromFeature(live, otherFeature),
      fillRevisionFromFeature(base, otherFeature),
      otherRevision,
      environmentIds,
      {},
    );
    if (!otherMerge.success) {
      throw new Error(
        `Feature Flag "${otherFeature.id}" has a merge conflict in its pending draft`,
      );
    }
    if (mergeResultHasChanges(otherMerge)) {
      await prevalidatePublishRevision({
        context,
        feature: otherFeature,
        revision: otherRevision,
        result: otherMerge.result,
        comment: `Experiment "${experiment.name}" started`,
      });
    }
  }
}

// A start that fails here is skipped: the publish already landed.
export async function applyExperimentStarts({
  context,
  feature,
  revision,
  plan,
  adminBypass,
  audit,
}: {
  context: Context;
  feature: FeatureInterface;
  revision: FeatureRevisionInterface;
  plan: ExperimentStartPlan;
  adminBypass: boolean;
  audit: (data: AuditInterfaceInput) => Promise<unknown>;
}): Promise<ExperimentStartResult> {
  const result: ExperimentStartResult = {
    started: [],
    scheduled: [],
    skipped: [],
  };
  const skipped = [...plan.skipped];

  for (const experiment of plan.startNow) {
    try {
      const reloaded =
        (await getExperimentById(context, experiment.id)) ?? experiment;
      // A checklist item unchecked while the draft was publishing counts. Judged
      // before the other flags' drafts publish, so a block publishes nothing.
      const { blocking } = await planStartGates(context, reloaded, {
        when: "now",
        skipChecklist: plan.gates.skipChecklist.includes(reloaded.id),
        bypassApproval: plan.gates.bypassApproval,
        publishing: publishingDraft(feature, revision),
      });
      const gate = blocking.at(0);
      if (gate) throw new Error(checklistReason(gate));
      const drafts = await publishPendingFeatureDraftsForExperiment(
        context,
        reloaded,
        adminBypass,
        false,
        feature.id,
      );
      if (drafts.failed.length > 0) {
        throw new Error(formatPendingDraftFailureMessage(drafts.failed));
      }
      // Edits made while the draft was publishing count, so it starts from here.
      const current = await getExperimentById(context, experiment.id);
      // Another flag in the same bulk publish may start it first.
      if (current?.status === "running") {
        result.started.push(experiment.id);
        continue;
      }
      if (
        !current ||
        current.status !== "draft" ||
        current.archived ||
        futureStart(current)
      ) {
        throw new Error("It changed while this draft was publishing");
      }
      const updated = await updateExperiment({
        context,
        experiment: current,
        changes: {
          ...(await checkedStartChanges(context, current)),
          ...scheduledStopOnStart(context, current),
        },
        guard: { dateUpdated: current.dateUpdated },
      });
      await audit({
        event: "experiment.status",
        entity: { object: "experiment", id: experiment.id },
        details: auditDetailsUpdate(current, updated),
      });
      result.started.push(experiment.id);
    } catch (e) {
      skipped.push({
        experimentId: experiment.id,
        experiment,
        reason: message(e),
        unhappy: true,
      });
    }
  }

  for (const experiment of plan.scheduled) {
    try {
      const { updated } = await approveScheduledExperimentStart({
        context: context as ReqContext,
        experimentId: experiment.id,
        // The plan already judged the checklist.
        skipChecklist: true,
        bypassApproval: adminBypass,
      });
      await audit({
        event: "experiment.update",
        entity: { object: "experiment", id: experiment.id },
        details: auditDetailsUpdate(experiment, updated),
      });
      result.scheduled.push(experiment.id);
    } catch (e) {
      skipped.push({
        experimentId: experiment.id,
        experiment,
        reason: message(e),
        unhappy: true,
      });
    }
  }

  for (const skip of skipped) {
    result.skipped.push({
      experimentId: skip.experimentId,
      reason: skip.reason,
    });
    if (!skip.unhappy || !skip.experiment) continue;
    try {
      await notifyStartOnPublishSkipped({
        context,
        experiment: skip.experiment,
        featureId: feature.id,
        revisionVersion: revision.version,
        reason: skip.reason,
      });
    } catch (e) {
      logger.error(e, "Failed to notify of a skipped experiment start");
    }
  }
  return result;
}

// Anyone who can edit the draft may, at any stage: it changes no review.
export async function setExperimentStartOnPublish(
  context: Context,
  {
    featureId,
    version,
    experimentId,
    start,
    skipChecklist = false,
  }: {
    featureId: string;
    version: number;
    experimentId: string;
    start: boolean;
    skipChecklist?: boolean;
  },
  attempt = 1,
): Promise<{ feature: FeatureInterface; revision: FeatureRevisionInterface }> {
  const feature = await getFeature(context, featureId);
  if (!feature) throw new NotFoundError("Could not find Feature Flag");
  if (!context.permissions.canEditFeatureDrafts(feature)) {
    context.permissions.throwPermissionError();
  }
  const revision = await getRevision({
    context,
    organization: context.org.id,
    featureId: feature.id,
    feature,
    version,
  });
  if (!revision) throw new NotFoundError("Could not find revision");
  if (!(ACTIVE_DRAFT_STATUSES as readonly string[]).includes(revision.status)) {
    throw new BadRequestError("Only an open draft can start experiments");
  }

  const current = (revision.experimentActions ?? []).find(
    (a) => a.experimentId === experimentId,
  );
  if (!!current === start && !!current?.skipChecklist === skipChecklist) {
    return { feature, revision };
  }
  if (start) {
    const experiment = await getExperimentById(context, experimentId);
    if (!experiment) throw new NotFoundError("Could not find experiment");
    // The publish may run with someone else's authority.
    if (
      skipChecklist &&
      !current?.skipChecklist &&
      !(await canStartExperiment(context, experiment))
    ) {
      context.permissions.throwPermissionError();
    }
    const launched = await draftExperimentsLaunchedByRevision(
      context,
      feature,
      revision,
    );
    if (!launched.some((exp) => exp.id === experimentId)) {
      throw new BadRequestError(
        "This draft doesn't put that experiment live as a draft, so it can't start it",
      );
    }
  }
  const experimentActions: RevisionExperimentAction[] = [
    ...(revision.experimentActions ?? []).filter(
      (a) => a.experimentId !== experimentId,
    ),
    ...(start
      ? [
          {
            mode: "start" as const,
            experimentId,
            ...(skipChecklist ? { skipChecklist } : {}),
          },
        ]
      : []),
  ];

  try {
    await updateRevision(
      context,
      feature,
      revision,
      { experimentActions },
      {
        user: context.auditUser,
        action: start
          ? "start experiment on publish"
          : "don't start experiment",
        subject: experimentId,
        value: JSON.stringify(experimentActions),
      },
      { guardDateUpdated: true },
    );
  } catch (e) {
    if (!(e instanceof RevisionContentChangedError) || attempt >= 3) throw e;
    return setExperimentStartOnPublish(
      context,
      { featureId, version, experimentId, start, skipChecklist },
      attempt + 1,
    );
  }
  const updated =
    (await getRevision({
      context,
      organization: context.org.id,
      featureId: feature.id,
      feature,
      version,
    })) ?? revision;
  await recordRevisionUpdate(
    context,
    feature,
    updated,
    start ? "experimentStart.set" : "experimentStart.remove",
    { environments: [], auditDetails: { experimentId } },
  );
  return { feature, revision: updated };
}
