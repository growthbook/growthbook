import {
  ExperimentSignalsInterface,
  experimentSignalsValidator,
} from "shared/validators";
import { getCollection } from "back-end/src/util/mongo.util";
import { MakeModelClass } from "./BaseModel";

export const COLLECTION_NAME = "experimentsignals";

const BaseClass = MakeModelClass({
  schema: experimentSignalsValidator,
  collectionName: COLLECTION_NAME,
  idPrefix: "sig_",
  globallyUniquePrimaryKeys: true,
  additionalIndexes: [{ fields: { organization: 1, experiment: 1, phase: 1 } }],
});

export class ExperimentSignalsModel extends BaseClass {
  public async deleteQueued(
    filter: { ids: string[] } | { experiment: string; phase: number },
  ): Promise<void> {
    await this._dangerousGetCollection().deleteMany({
      organization: this.context.org.id,
      status: "queued",
      ...("ids" in filter
        ? { id: { $in: filter.ids } }
        : { experiment: filter.experiment, phase: filter.phase }),
    });
  }

  // No read first: the failure may be that the document cannot be read
  public async errorQueued(id: string, error: string): Promise<void> {
    await this._dangerousGetCollection().updateOne(
      { organization: this.context.org.id, id, status: "queued" },
      { $set: { status: "error", error, dateUpdated: new Date() } },
    );
  }

  /** Cross-tenant query for the DAG job's sweep. */
  public static async dangerousFindStatusesByIds(
    ids: string[],
  ): Promise<Pick<ExperimentSignalsInterface, "id" | "status">[]> {
    if (!ids.length) return [];
    const docs = await getCollection<ExperimentSignalsInterface>(
      COLLECTION_NAME,
    )
      .find({ id: { $in: ids } }, { projection: { _id: 0, id: 1, status: 1 } })
      .toArray();
    return docs.map(({ id, status }) => ({ id, status }));
  }

  /** Cross-tenant delete for the DAG job's sweep. */
  public static async dangerousDeleteQueuedByIds(ids: string[]): Promise<void> {
    await getCollection(COLLECTION_NAME).deleteMany({
      id: { $in: ids },
      status: "queued",
    });
  }

  protected canRead(doc: ExperimentSignalsInterface) {
    const { experiment } = this.getForeignRefs(doc);
    return this.context.permissions.canReadSingleProjectResource(
      experiment?.project,
    );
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
}
