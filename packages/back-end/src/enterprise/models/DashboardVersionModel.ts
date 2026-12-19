import {
  dashboardVersionInterface,
  DashboardVersionInterface,
} from "shared/enterprise";
import { isUndefined, omitBy } from "lodash";
import { MakeModelClass } from "back-end/src/models/BaseModel";

const BaseClass = MakeModelClass({
  schema: dashboardVersionInterface,
  collectionName: "dashboardversions",
  idPrefix: "dashv_",
  globallyUniquePrimaryKeys: true,
  additionalIndexes: [
    // Also what limits a dashboard to one draft: the draft's number is fixed.
    {
      fields: { organization: 1, dashboardId: 1, version: 1 },
      unique: true,
    },
  ],
});

// Access is decided by the parent dashboard: only call this through services/dashboardVersions.
export class DashboardVersionModel extends BaseClass {
  protected canRead() {
    return true;
  }
  protected canCreate() {
    return true;
  }
  protected canUpdate() {
    return true;
  }
  protected canDelete() {
    return true;
  }

  public getVersion(dashboardId: string, version: number) {
    return this._findOne({ dashboardId, version });
  }

  public getDraft(dashboardId: string) {
    return this._findOne({ dashboardId, status: "draft" });
  }

  // New chart results are no edit: saved without moving dateUpdated, which publish compares.
  public async saveDraftResults(
    draft: DashboardVersionInterface,
    content: DashboardVersionInterface["content"],
  ): Promise<boolean> {
    const { matchedCount } = await this._dangerousGetCollection().updateOne(
      {
        organization: this.context.org.id,
        id: draft.id,
        status: "draft",
        dateUpdated: draft.dateUpdated,
      },
      // A raw write: an undefined key would be stored as null, which the schema refuses.
      { $set: { content: omitBy(content, isUndefined) } },
    );
    return matchedCount > 0;
  }

  public getAllDrafts() {
    return this._find({ status: "draft" });
  }

  // Loses to a publish that claimed the draft first, instead of deleting what it published or the draft started after it.
  public async deleteDraft(
    dashboardId: string,
    version: number,
  ): Promise<boolean> {
    const res = await this._dangerousGetCollection().deleteOne({
      organization: this.context.org.id,
      dashboardId,
      status: "draft",
      version,
    });
    return res.deletedCount === 1;
  }

  public getAllForDashboard(dashboardId: string) {
    return this._find({ dashboardId });
  }

  public async deleteAllForDashboard(dashboardId: string) {
    await this._dangerousGetCollection().deleteMany({
      organization: this.context.org.id,
      dashboardId,
    });
  }
}
