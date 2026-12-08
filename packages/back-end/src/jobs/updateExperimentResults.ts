import Agenda, { Job } from "agenda";
import { getScopedSettings } from "shared/settings";
import { isAutoSnapshotScheduled } from "shared/experiments";
import {
  getExperimentById,
  getExperimentsToUpdate,
  getExperimentsToUpdateLegacy,
  updateExperiment,
} from "back-end/src/models/ExperimentModel";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import {
  startResultsUpdate,
  determineNextDate,
  getAdditionalExperimentAnalysisSettings,
  getDefaultExperimentAnalysisSettings,
  getSettingsForSnapshotMetrics,
  updateExperimentBanditSettings,
} from "back-end/src/services/experiments";
import { getScheduledAnalysisEndDate } from "back-end/src/services/scheduledAnalysisEndDate";
import { findLatestSuccessfulSnapshotEndDate } from "back-end/src/models/ExperimentSnapshotModel";
import {
  SnapshotInProgressError,
  UnrecoverableSnapshotError,
} from "back-end/src/util/errors";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";
import { getMetricMap } from "back-end/src/models/MetricModel";
import { notifyAutoUpdate } from "back-end/src/services/experimentNotifications";
import { EXPERIMENT_REFRESH_FREQUENCY } from "back-end/src/util/secrets";
import { logger } from "back-end/src/util/logger";
import { getFactTableMap } from "back-end/src/models/FactTableModel";
import { CasConflictError } from "back-end/src/models/BaseModel";

// Time between experiment result updates (default 6 hours)
const UPDATE_EVERY = EXPERIMENT_REFRESH_FREQUENCY * 60 * 60 * 1000;

const QUEUE_EXPERIMENT_UPDATES = "queueExperimentUpdates";

const UPDATE_SINGLE_EXP = "updateSingleExperiment";
type UpdateSingleExpJob = Job<{
  organization: string;
  experimentId: string;
}>;

export default async function (agenda: Agenda) {
  agenda.define(QUEUE_EXPERIMENT_UPDATES, async () => {
    // Old way of queuing experiments based on a fixed schedule
    // Will remove in the future when it's no longer needed
    const ids = await legacyQueueExperimentUpdates();

    // New way, based on dynamic schedules
    const experiments = await getExperimentsToUpdate(ids);

    for (let i = 0; i < experiments.length; i++) {
      await queueExperimentUpdate(
        experiments[i].organization,
        experiments[i].id,
      );
    }
  });

  agenda.define(UPDATE_SINGLE_EXP, updateSingleExperiment);

  // Update experiment results
  await startUpdateJob();

  async function legacyQueueExperimentUpdates() {
    // All experiments that haven't been updated in at least UPDATE_EVERY ms
    const latestDate = new Date(Date.now() - UPDATE_EVERY);

    const experiments = await getExperimentsToUpdateLegacy(latestDate);

    for (let i = 0; i < experiments.length; i++) {
      await queueExperimentUpdate(
        experiments[i].organization,
        experiments[i].id,
      );
    }

    return experiments.map((e) => e.id);
  }

  async function startUpdateJob() {
    const updateResultsJob = agenda.create(QUEUE_EXPERIMENT_UPDATES, {});
    updateResultsJob.unique({});
    updateResultsJob.repeatEvery("5 minutes");
    await updateResultsJob.save();
  }

  async function queueExperimentUpdate(
    organization: string,
    experimentId: string,
  ) {
    const job = agenda.create(UPDATE_SINGLE_EXP, {
      organization,
      experimentId,
    }) as UpdateSingleExpJob;

    job.unique({
      experimentId,
      organization,
    });
    job.schedule(new Date());
    await job.save();
  }
}

export const updateSingleExperiment = async (job: UpdateSingleExpJob) => {
  const experimentId = job.attrs.data?.experimentId;
  const orgId = job.attrs.data?.organization;

  if (!experimentId || !orgId) return;

  const context = await getContextForAgendaJobByOrgId(orgId);

  const { org: organization } = context;

  const experiment = await getExperimentById(context, experimentId);
  // Check if it is scheduled again because it might have changed between queued and now
  if (!experiment || !isAutoSnapshotScheduled(experiment)) return;

  // Push the next attempt out, even when the schedule is off, so the queue
  // doesn't retry every 5 minutes
  if (organization.suspended) {
    await updateExperiment({
      context,
      experiment,
      changes: {
        nextSnapshotAttempt:
          determineNextDate(organization.settings?.updateSchedule ?? null) ??
          new Date(Date.now() + UPDATE_EVERY),
      },
    });
    return;
  }

  let project = null;
  if (experiment.project) {
    project = await context.models.projects.getById(experiment.project);
  }
  // With the experiment, as a manual refresh resolves them.
  const { settings: scopedSettings } = getScopedSettings({
    organization: context.org,
    project: project ?? undefined,
    experiment,
  });

  // Disable auto snapshots for the experiment so it doesn't keep trying to update if schedule is off (non-bandits only)
  if (
    organization?.settings?.updateSchedule?.type === "never" &&
    experiment.type !== "multi-armed-bandit"
  ) {
    await updateExperiment({
      context,
      experiment,
      changes: {
        autoSnapshots: false,
      },
    });
    return;
  }

  const phaseIndex = experiment.phases.length - 1;
  const phase = experiment.phases[phaseIndex];
  const updateSchedule = organization.settings?.updateSchedule ?? null;
  const now = new Date();
  const cutoff =
    experiment.type !== "multi-armed-bandit" && phase && !phase.dateEnded
      ? getScheduledAnalysisEndDate(updateSchedule, now)
      : null;
  if (phase && cutoff) {
    const latestEndDate = await findLatestSuccessfulSnapshotEndDate(context, {
      experiment: experiment.id,
      phase: phaseIndex,
    });
    // A cutoff before the phase started leaves no data to analyze yet. A newer
    // update (e.g. a manual one) may already cover a later cutoff; re-running
    // would replace fresher results with older ones. An end date in the future
    // (left by a phase end that was later cleared) must not hold off updates
    // until that date.
    const skipReason =
      cutoff <= (phase.lookbackStartDate ?? phase.dateStarted)
        ? "cutoff is before the phase started"
        : latestEndDate && latestEndDate >= cutoff && latestEndDate <= now
          ? "latest snapshot already covers"
          : null;
    if (skipReason) {
      logger.info(
        `Skipping scheduled update for experiment ${experimentId}: ${skipReason} ${cutoff.toISOString()}`,
      );
      const nextUpdate = determineNextDate(updateSchedule);
      if (nextUpdate) {
        await updateExperiment({
          context,
          experiment,
          changes: { nextSnapshotAttempt: nextUpdate },
        });
      }
      return;
    }
  }

  try {
    logger.info("Start Refreshing Results for experiment " + experimentId);
    const datasource = await getDataSourceById(
      context,
      experiment.datasource || "",
    );
    if (!datasource) {
      throw new UnrecoverableSnapshotError(
        "Error refreshing experiment, could not find datasource",
      );
    }

    const { regressionAdjustmentEnabled, settingsForSnapshotMetrics } =
      await getSettingsForSnapshotMetrics(context, experiment);

    const metricGroups = await context.models.metricGroups.getAll();

    const analysisSettings = getDefaultExperimentAnalysisSettings({
      statsEngine: experiment.statsEngine || scopedSettings.statsEngine.value,
      experiment,
      organization,
      regressionAdjustmentEnabled,
      postStratificationEnabled: scopedSettings.postStratificationEnabled.value,
      pValueThreshold: scopedSettings.pValueThreshold.value,
      pValueCorrection: scopedSettings.pValueCorrection.value,
      metricGroups,
    });

    const metricMap = await getMetricMap(context);
    const factTableMap = await getFactTableMap(context);

    let reweight =
      experiment.type === "multi-armed-bandit" &&
      experiment.banditStage === "exploit";

    if (experiment.type === "multi-armed-bandit" && !reweight) {
      // Quick check to see if we're about to enter "exploit" stage and will need to reweight
      const tempChanges = updateExperimentBanditSettings({
        experiment,
        isScheduled: true,
      });
      if (tempChanges.banditStage === "exploit") {
        reweight = true;
      }
    }

    const queryRunner = await startResultsUpdate({
      experiment,
      context,
      phaseIndex,
      defaultAnalysisSettings: analysisSettings,
      additionalAnalysisSettings:
        getAdditionalExperimentAnalysisSettings(analysisSettings),
      settingsForSnapshotMetrics: settingsForSnapshotMetrics || [],
      metricMap,
      factTableMap,
      useCache: true,
      type: "standard",
      triggeredBy: "schedule",
      reweight,
      cutoff,
    });
    await queryRunner.waitForResults();
    const currentSnapshot = queryRunner.model;

    logger.info(
      "Successfully Refreshed Results for experiment " + experimentId,
    );

    if (experiment.type === "multi-armed-bandit") {
      // Re-read: the user may have edited the experiment while the queries ran.
      const latest = await getExperimentById(context, experimentId);
      if (!latest) {
        logger.info(
          `Skipping bandit update for experiment ${experimentId}: experiment no longer exists`,
        );
        return;
      }
      // phaseIndex and the snapshot belong to the phase that was analyzed.
      if (latest.phases.length !== experiment.phases.length) {
        logger.info(
          `Skipping bandit update for experiment ${experimentId}: a phase was added during the analysis`,
        );
        return;
      }
      const changes = updateExperimentBanditSettings({
        experiment: latest,
        snapshot: currentSnapshot,
        reweight:
          currentSnapshot?.banditResult?.reweight &&
          latest.banditStage === "exploit",
        isScheduled: true,
      });
      try {
        await updateExperiment({
          context,
          experiment: latest,
          changes,
          guard: { dateUpdated: latest.dateUpdated },
        });
      } catch (e) {
        if (!(e instanceof CasConflictError)) throw e;
        // The next scheduled run retries with the newer experiment.
        logger.info(
          `Skipping bandit update for experiment ${experimentId}: it was edited while the update was being applied`,
        );
      }
    }
  } catch (e) {
    // Lock contention is transient so we don't disable auto-updates
    if (e instanceof SnapshotInProgressError) {
      logger.info(
        "Skipping auto-update for experiment " +
          experimentId +
          ": incremental refresh already in progress",
      );
      return;
    }

    logger.error(e, "Failed to update experiment: " + experimentId);
    // Turn off auto-updating for the future (bandits keep retrying unless the failure is deterministic)
    if (
      experiment.type === "multi-armed-bandit" &&
      !(e instanceof UnrecoverableSnapshotError)
    ) {
      return;
    }
    try {
      await updateExperiment({
        context,
        experiment,
        changes: {
          autoSnapshots: false,
        },
      });

      await notifyAutoUpdate({ context, experiment, success: true });
    } catch (e) {
      logger.error(e, "Failed to turn off autoSnapshots: " + experimentId);
      await notifyAutoUpdate({ context, experiment, success: false });
    }
  }
};
