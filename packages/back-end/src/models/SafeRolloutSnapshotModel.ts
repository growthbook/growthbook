import { FilterQuery } from "mongoose";
import {
  SafeRolloutSnapshotInterface,
  safeRolloutSnapshotInterface,
} from "shared/validators";
import {
  findAnalysisComputeFailure,
  getSafeRolloutSnapshotAnalysis,
} from "shared/util";
import { updateSafeRolloutTimeSeries } from "back-end/src/services/safeRolloutTimeSeries";
import {
  getSafeRolloutAnalysisSummary,
  notifySafeRolloutChange,
} from "back-end/src/services/safeRolloutSnapshots";
import { getFeature } from "back-end/src/models/FeatureModel";
import {
  checkAndRollbackSafeRollout,
  updateRampUpSchedule,
} from "back-end/src/enterprise/saferollouts/safeRolloutUtils";
import { evaluateRampScheduleAfterSafeRolloutSnapshot } from "back-end/src/services/rampScheduleEvaluator";
import { MakeModelClass } from "./BaseModel";

const COLLECTION_NAME = "saferolloutsnapshots";

const BaseClass = MakeModelClass({
  schema: safeRolloutSnapshotInterface,
  collectionName: COLLECTION_NAME,
  idPrefix: "srsnp_",
  globallyUniquePrimaryKeys: true,
  additionalIndexes: [
    {
      fields: {
        organization: 1,
        safeRolloutId: 1,
        dimension: 1,
        status: 1,
        dateCreated: -1,
      },
    },
    // Backs the cross-org stalled-snapshot reaper scan in expireOldQueries,
    // which runs every minute: status equality, then the dateCreated window
    // and sort. Mirrors the interleavingsnapshots index.
    {
      fields: {
        status: 1,
        dateCreated: -1,
      },
    },
  ],
});

export class SafeRolloutSnapshotModel extends BaseClass {
  // Snapshots are created/updated/deleted by the job scheduler, not user
  // actions, so permission checks are bypassed here. There is no external
  // API endpoint that exposes these mutations directly.
  protected canCreate() {
    return true;
  }
  protected canRead(doc: SafeRolloutSnapshotInterface) {
    const { datasource } = this.getForeignRefs(doc);

    return this.context.permissions.canReadMultiProjectResource(
      datasource?.projects,
    );
  }
  protected canUpdate() {
    return true;
  }
  protected canDelete() {
    return true;
  }

  public async getSnapshotForSafeRollout({
    safeRolloutId,
    dimension,
    beforeSnapshot,
    withResults = true,
  }: {
    safeRolloutId: string;
    dimension?: string;
    beforeSnapshot?: SafeRolloutSnapshotInterface;
    withResults?: boolean;
  }): Promise<SafeRolloutSnapshotInterface | undefined> {
    const query: FilterQuery<SafeRolloutSnapshotInterface> = {
      safeRolloutId,
      dimension: dimension || null,
    };

    const all = await super._find(
      {
        ...query,
        status: {
          $in: withResults ? ["success"] : ["success", "running", "error"],
        },
        ...(beforeSnapshot
          ? { dateCreated: { $lt: beforeSnapshot.dateCreated } }
          : {}),
      },
      {
        sort: { dateCreated: -1 },
        limit: 1,
        // Bypassing pages in Mongo instead of loading every snapshot; permissions are checked below.
        bypassReadPermissionChecks: true,
      },
    );

    const [latest] = await this.filterByReadPermissions(all);
    return latest;
  }

  protected async afterUpdate(
    _existingDoc: SafeRolloutSnapshotInterface,
    _updates: Partial<SafeRolloutSnapshotInterface>,
    updatedDoc: SafeRolloutSnapshotInterface,
  ) {
    const latestSafeRolloutSnapshot = await this.getSnapshotForSafeRollout({
      safeRolloutId: updatedDoc.safeRolloutId,
      withResults: false,
    });

    // Ensure we only update the summary for the latest snapshot (or the new if it's the first one)
    const isLatestSnapshot =
      latestSafeRolloutSnapshot === null ||
      latestSafeRolloutSnapshot?.id === updatedDoc.id;

    if (isLatestSnapshot && updatedDoc.status === "success") {
      const safeRollout = await this.context.models.safeRollout.getById(
        updatedDoc.safeRolloutId,
      );
      if (!safeRollout) {
        throw new Error("Safe rollout not found");
      }

      const safeRolloutAnalysisSummary = await getSafeRolloutAnalysisSummary({
        context: this.context,
        safeRollout,
        safeRolloutSnapshot: updatedDoc,
      });

      const updatedSafeRollout =
        await this.context.models.safeRollout.updateById(safeRollout.id, {
          analysisSummary: safeRolloutAnalysisSummary,
        });

      if (safeRollout.rampScheduleId) {
        await evaluateRampScheduleAfterSafeRolloutSnapshot(
          this.context,
          updatedSafeRollout,
        );
        // Fall through: ramp-linked safe rollouts still need webhook/notification
        // events for data-quality signals (SRM, multiple exposures, ship, rollback).
        // evaluateRampScheduleAfterSafeRolloutSnapshot handles the mechanical ramp
        // action (pause/advance/rollback) but does not fire customer notifications.
      }

      const notificationTriggered = await notifySafeRolloutChange({
        context: this.context,
        updatedSafeRollout,
        safeRolloutSnapshot: updatedDoc,
      });

      try {
        await updateSafeRolloutTimeSeries({
          context: this.context,
          safeRollout: updatedSafeRollout,
          safeRolloutSnapshot: updatedDoc,
          notificationTriggered,
        });
      } catch (e) {
        this.context.logger.error(
          { err: e, safeRolloutId: safeRollout.id, snapshotId: updatedDoc.id },
          "Failed to update Safe Rollout time series data",
        );
      }

      // Ramp-linked SRs monitor a rollout rule — there is no safe-rollout type
      // rule on the feature, so feature/rule lookup and checkAndRollbackSafeRollout
      // only apply to standalone (non-ramp) SRs.
      if (!safeRollout.rampScheduleId) {
        const feature = await getFeature(this.context, safeRollout.featureId);
        if (!feature) {
          throw new Error("Feature not found");
        }
        // Locate the safe-rollout rule by safeRolloutId on the flat rules array.
        const matchingRule = (feature.rules ?? []).find(
          (r) =>
            r.type === "safe-rollout" && r.safeRolloutId === safeRollout.id,
        );
        if (!matchingRule) {
          throw new Error("Rule not found");
        }

        const status = await checkAndRollbackSafeRollout({
          context: this.context,
          updatedSafeRollout,
          safeRolloutSnapshot: updatedDoc,
          ruleId: matchingRule.id,
          feature,
        });
        const hasUnknownGuardrail =
          findAnalysisComputeFailure(
            getSafeRolloutSnapshotAnalysis(updatedDoc),
          ) !== null;
        if (status === "running" && !hasUnknownGuardrail) {
          await updateRampUpSchedule({
            context: this.context,
            safeRollout,
          });
        }
      }
    }
  }
}
