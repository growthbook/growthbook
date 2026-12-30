import { UpdateFilter } from "mongodb";
import {
  UpdateWatchOptions,
  WatchInterface,
  watchSchema,
  WatchList,
  WatchTopic,
} from "shared/validators";
import { MakeModelClass } from "./BaseModel";

const BaseClass = MakeModelClass({
  schema: watchSchema,
  pKey: ["userId", "organization"] as const,
  collectionName: "watches",
  idPrefix: "watch_",
  readonlyFields: [],
  // Each change to an item asks who watches it.
  additionalIndexes: [
    { fields: { organization: 1, experiments: 1 } },
    { fields: { organization: 1, features: 1 } },
    { fields: { organization: 1, configs: 1 } },
    { fields: { organization: 1, constants: 1 } },
    { fields: { organization: 1, savedGroups: 1 } },
  ],
});

export class WatchModel extends BaseClass {
  protected canCreate(): boolean {
    return true;
  }
  protected canRead(): boolean {
    return true;
  }
  protected canUpdate(): boolean {
    return true;
  }
  protected canDelete(): boolean {
    return true;
  }

  protected migrate(legacyWatch: unknown): WatchInterface {
    const typecast = legacyWatch as WatchInterface;
    return {
      ...typecast,
      dateCreated: typecast.dateCreated ?? new Date(),
      dateUpdated: typecast.dateUpdated ?? new Date(),
    };
  }

  public async getWatchedByUser(
    userId: string,
  ): Promise<WatchInterface | null> {
    return await this._findOne({
      userId,
    });
  }

  // Null topics means all of them.
  public async getWatchers(
    type: WatchList,
    item: string,
  ): Promise<{ userId: string; topics: WatchTopic[] | null }[]> {
    // Each list can hold everything a person ever watched.
    const projection = {
      experiments: 0,
      features: 0,
      configs: 0,
      constants: 0,
      savedGroups: 0,
    } as const satisfies Record<WatchList, 0>;
    const watchers = await this._find({ [type]: item }, { projection });
    return watchers.map((w) => ({
      userId: w.userId,
      topics:
        w.topics?.find((t) => t.type === type && t.item === item)?.topics ??
        null,
    }));
  }

  // A re-watch writes nothing (FerretDB 2.x duplicates the array on a no-op
  // $addToSet); a new item is one atomic upsert, so concurrent creates can't collide.
  public async upsertWatch({ userId, item, type }: UpdateWatchOptions) {
    const collection = this._dangerousGetCollection();
    const watcher = { organization: this.context.org.id, userId };
    const watching = await collection.findOne(
      { ...watcher, [type]: item },
      { projection: { _id: 1 } },
    );
    if (watching) return;
    const now = new Date();
    await collection.updateOne(
      watcher,
      {
        $addToSet: { [type]: item },
        $set: { dateUpdated: now },
        $setOnInsert: {
          dateCreated: now,
          ...(type === "experiments" ? {} : { experiments: [] }),
          ...(type === "features" ? {} : { features: [] }),
        },
      },
      { upsert: true },
    );
  }

  // Watches the item for just these topics, or for every one when null.
  public async setTopics(
    { userId, item, type }: UpdateWatchOptions,
    topics: WatchTopic[] | null,
  ) {
    const collection = this._dangerousGetCollection();
    const watcher = { organization: this.context.org.id, userId };
    const $pull: UpdateFilter<WatchInterface> = { topics: { type, item } };
    await collection.updateOne(watcher, { $pull });
    if (!topics) return;
    const $push: UpdateFilter<WatchInterface> = {
      topics: { type, item, topics },
    };
    await collection.updateOne(watcher, { $push });
  }

  public async deleteWatchedByEntity({
    userId,
    type,
    item,
  }: UpdateWatchOptions) {
    await this.unwatch({ userId }, type, item);
  }

  public async removeEntityFromAllWatchers({
    type,
    item,
  }: Omit<UpdateWatchOptions, "userId">) {
    await this.unwatch({}, type, item);
  }

  // A single $pull, so a concurrent watch or unwatch is not overwritten.
  private async unwatch(
    who: { userId?: string },
    type: WatchList,
    item: string,
  ) {
    const $pull: UpdateFilter<WatchInterface> = {
      [type]: item,
      topics: { type, item },
    };
    await this._dangerousGetCollection().updateMany(
      { organization: this.context.org.id, ...who, [type]: item },
      { $pull, $set: { dateUpdated: new Date() } },
    );
  }
}
