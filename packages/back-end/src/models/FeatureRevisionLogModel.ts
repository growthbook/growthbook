import {
  ANY_REVIEW_FOOTPRINT,
  featureReviewCandidateProjects,
} from "shared/util";
import {
  canCommentOnRevisionEntity,
  NO_ENVIRONMENT_BINDING,
} from "shared/permissions";
import { eventUserIdentity } from "shared/validators";
import { FeatureInterface } from "shared/types/feature";
import type { ReviewAnchor } from "shared/validators";
import {
  assertAnchorFor,
  assertReaction,
} from "back-end/src/notifications/anchors";
import {
  FeatureRevisionLogInterface,
  featureRevisionLogValidator,
} from "back-end/src/validators/feature-revision-log";
import { NotFoundError } from "back-end/src/util/errors";
import { logPayload } from "back-end/src/models/featureRevisionLogValue";
import {
  deletedCommentPayload,
  featureVerdictStands,
  isCommentDeletedLogEntry,
  planCommentRemoval,
  STANDING_VERDICT_MESSAGE,
} from "back-end/src/reviews/commentRemoval";
import { isVerdictLogEntry } from "back-end/src/reviews/verdictLog";
import { MakeModelClass } from "./BaseModel";

export const COLLECTION_NAME = "featurerevisionlog";

// Author-editable entries: authors can rewrite the comment text on their own
// entries for these actions. Verdicts (Approved / Requested Changes) are
// editable too, but only `value.comment` changes — the action stays immutable.
// To retract a verdict outright, use `undoReview`.
const EDITABLE_AUTHOR_ACTIONS = new Set([
  "Comment",
  "Approved",
  "Requested Changes",
]);

// Author-deletable entries: deletion is restricted to plain "Comment"
// entries to preserve the audit trail. A verdict's card is deleted by marking
// its entry instead (see `deleteOwnedEntry`).
const DELETABLE_AUTHOR_ACTIONS = new Set(["Comment"]);

const BaseClass = MakeModelClass({
  schema: featureRevisionLogValidator,
  collectionName: COLLECTION_NAME,
  idPrefix: "frl_",
  auditLog: {
    entity: "featureRevisionLog",
    createEvent: "featureRevisionLog.create",
    updateEvent: "featureRevisionLog.update",
    deleteEvent: "featureRevisionLog.delete",
  },
  globallyUniquePrimaryKeys: true,
  additionalIndexes: [
    {
      fields: {
        organization: 1,
        featureId: 1,
        version: 1,
      },
    },
  ],
});

export class FeatureRevisionLogModel extends BaseClass {
  protected canRead(doc: FeatureRevisionLogInterface): boolean {
    const { feature } = this.getForeignRefs(doc);

    return this.context.permissions.canReadSingleProjectResource(
      feature?.project,
    );
  }

  protected canCreate(doc: FeatureRevisionLogInterface): boolean {
    const { feature } = this.getForeignRefs(doc);
    if (!feature) {
      throw new Error("Feature not found for FeatureRevisionLog");
    }
    // An entry is the RECORD of an already-gated action, and every writer is
    // fire-and-forget — a per-action-class check asks for rights the actor never
    // needed, then drops the entry silently when they differ (a reviewer's
    // changes-requested cancels a pending schedule, which is publish-class). Any
    // authority over the flag suffices; environments are unbound because the
    // record isn't environment-specific. Actions an author may take with none of
    // these (discard, reopen, recall, undo review) record without this check.
    const permissions = this.context.permissions;
    return (
      permissions.canCreateFeature(feature, NO_ENVIRONMENT_BINDING) ||
      permissions.canEditFeatureDrafts(feature) ||
      permissions.canReviewFeatureDrafts(
        feature,
        ANY_REVIEW_FOOTPRINT,
        featureReviewCandidateProjects(feature, this.context.org.settings),
      ) ||
      permissions.canPublishFeature(feature, NO_ENVIRONMENT_BINDING) ||
      permissions.canRevertFeature(feature, NO_ENVIRONMENT_BINDING) ||
      permissions.canDeleteFeature(feature, NO_ENVIRONMENT_BINDING) ||
      permissions.canAddComment(feature.project ? [feature.project] : [])
    );
  }

  // Owner check shared by update / delete. Action membership is checked by
  // the specific protected method to allow different edit vs delete policies.
  private isOwnedEntry(doc: FeatureRevisionLogInterface): boolean {
    const authorId = eventUserIdentity(doc.user ?? null);
    if (!authorId || authorId !== this.context.actorId) return false;
    // An assuming key keeps its own comments only where it could post them.
    const { feature } = this.getForeignRefs(doc);
    return this.context.authorRightsAllow((keyContext) =>
      canCommentOnRevisionEntity(
        keyContext.permissions,
        "feature",
        null,
        feature ?? {},
      ),
    );
  }

  protected canUpdate(existing: FeatureRevisionLogInterface): boolean {
    if (!EDITABLE_AUTHOR_ACTIONS.has(existing.action)) return false;
    return this.isOwnedEntry(existing);
  }

  protected canDelete(existing: FeatureRevisionLogInterface): boolean {
    if (!DELETABLE_AUTHOR_ACTIONS.has(existing.action)) return false;
    return this.isOwnedEntry(existing);
  }

  // Minted ahead of a fire-and-forget create so callers can reference the entry.
  public newId() {
    return this._generateId();
  }

  public async getAllByFeatureIdAndVersion({
    featureId,
    version,
  }: {
    featureId: string;
    version: number;
  }) {
    return await this._find({ featureId, version });
  }

  // The route addresses an entry as feature/version/logId, but the document
  // lookup is by logId alone — verify the entry actually belongs to the
  // feature+revision in the URL so callers can't mutate entries on other
  // features they happen to own comments on.
  private assertEntryInScope(
    existing: FeatureRevisionLogInterface,
    scope: { featureId: string; version: number },
  ): void {
    if (
      existing.featureId !== scope.featureId ||
      existing.version !== scope.version
    ) {
      throw new NotFoundError("Could not find revision log entry");
    }
  }

  // Update only the `comment` field inside a log entry's `value` JSON. Keeps
  // the action/verdict intact so verdict-bearing entries (Approved, Requested
  // Changes) retain their semantics — only the comment text changes.
  public async updateCommentText(
    id: string,
    newComment: string,
    scope: { featureId: string; version: number },
    anchor?: ReviewAnchor | null,
  ) {
    assertAnchorFor(anchor, "feature");
    // Guarded on `value`, so a resolve landing between the read and the write
    // isn't overwritten.
    const updated = await this.updateWithCas(id, ["value"], (existing) => {
      this.assertEntryInScope(existing, scope);
      if (isCommentDeletedLogEntry(existing)) {
        throw new NotFoundError("Could not find revision log entry");
      }
      assertReaction(
        anchor === undefined ? existing.anchor : anchor,
        !isVerdictLogEntry(existing),
        newComment,
      );
      const payload = logPayload(existing.value);
      payload.comment = newComment;
      return {
        value: JSON.stringify(payload),
        ...(anchor !== undefined ? { anchor: anchor ?? undefined } : {}),
      };
    });
    if (!updated) {
      throw new NotFoundError("Could not find revision log entry");
    }
    return updated;
  }

  // Mark the caller's own change request resolved. Only `value.resolved`
  // changes; withdrawing the verdict it carried is the caller's to do.
  public async markChangeRequestResolved(
    id: string,
    scope: { featureId: string; version: number },
  ) {
    // Already resolved: nothing to write, but the caller may still owe the
    // retraction a failed attempt left undone.
    let resolved: FeatureRevisionLogInterface | null = null;
    // Guarded on `value`, so an edit landing between the read and the write
    // isn't overwritten.
    const updated = await this.updateWithCas(id, ["value"], (existing) => {
      this.assertEntryInScope(existing, scope);
      if (existing.action !== "Requested Changes") {
        throw new Error("Only a change request can be resolved");
      }
      if (!this.isOwnedEntry(existing)) {
        this.context.permissions.throwPermissionError();
      }
      const payload = logPayload(existing.value);
      if (payload.resolved === true) {
        resolved = existing;
        return null;
      }
      payload.resolved = true;
      return { value: JSON.stringify(payload) };
    });
    const result = updated ?? resolved;
    if (!result) {
      throw new NotFoundError("Could not find revision log entry");
    }
    return result;
  }

  // A verdict entry is the review's history, so it is marked, not removed.
  public async deleteOwnedEntry(
    id: string,
    scope: { featureId: string; version: number },
    active: readonly { userId: string; status: string }[],
  ) {
    const existing = await this.getById(id);
    if (!existing) return undefined;
    this.assertEntryInScope(existing, scope);
    const thread = await this.getAllByFeatureIdAndVersion(scope);
    const plan = planCommentRemoval(thread, id, isVerdictLogEntry);
    if (isVerdictLogEntry(existing)) {
      if (!this.isOwnedEntry(existing)) {
        this.context.permissions.throwPermissionError();
      }
      if (featureVerdictStands(existing, thread, active)) {
        throw new Error(STANDING_VERDICT_MESSAGE);
      }
      await this.updateById(id, {
        value: deletedCommentPayload(logPayload(existing.value)),
      });
    } else if (plan.placeholder) {
      await this._updateOne(existing, {
        user: null,
        value: "{}",
        deleted: true,
      });
    } else {
      await this.delete(existing);
    }
    // Emptied placeholders and others' reactions go with it; neither has an
    // author who could pass `canDelete`.
    for (const entry of thread) {
      if (entry.id !== id && plan.remove.includes(entry.id)) {
        await this._deleteOne(entry, undefined, true);
      }
    }
    return existing;
  }

  public async deleteAllByFeature(feature: FeatureInterface) {
    // We should keep the log unless the feature itself is deleted.
    if (
      !this.context.permissions.canDeleteFeature(
        feature,
        NO_ENVIRONMENT_BINDING,
      )
    ) {
      throw new Error("You do not have access to delete this resource");
    }

    return await this._dangerousGetCollection().deleteMany({
      organization: this.context.org.id,
      featureId: feature.id,
    });
  }

  // Compensation for a landing that recorded a revision and then never wrote:
  // the revision doc is deleted by its creator, and its log rows must not
  // survive to be adopted by a later revision that reuses the version number.
  // No permission gate — the caller was authorized for the landing itself, and
  // this only ever removes rows for a revision that no longer exists.
  public async deleteAllByFeatureIdAndVersion(
    featureId: string,
    version: number,
  ) {
    return await this._dangerousGetCollection().deleteMany({
      organization: this.context.org.id,
      featureId,
      version,
    });
  }
}
