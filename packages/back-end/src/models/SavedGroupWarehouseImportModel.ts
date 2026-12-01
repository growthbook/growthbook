import { savedGroupWarehouseImportValidator } from "shared/validators";
import { MakeModelClass } from "./BaseModel";

const BaseClass = MakeModelClass({
  schema: savedGroupWarehouseImportValidator,
  collectionName: "savedgroupwarehouseimports",
  idPrefix: "sgwimp_",
  globallyUniquePrimaryKeys: true,
  readonlyFields: ["savedGroupId", "createdBy", "source"],
  additionalIndexes: [
    { fields: { organization: 1, savedGroupId: 1, dateCreated: -1 } },
  ],
});

/**
 * Imports of warehouse data into remote Saved Groups. Access is checked on the
 * Saved Group by `services/savedGroupWarehouseImports.ts`, the only caller.
 */
export class SavedGroupWarehouseImportModel extends BaseClass {
  protected canRead(): boolean {
    return true;
  }
  protected canCreate(): boolean {
    return true;
  }
  protected canUpdate(): boolean {
    return true;
  }
  protected canDelete(): boolean {
    return false;
  }

  public async getRunning(savedGroupId: string) {
    return this._findOne({ savedGroupId, status: "running" });
  }
}
