import isEqual from "lodash/isEqual";
import type { UpdateFilter } from "mongodb";
import {
  MuteChanges,
  MutedTarget,
  notificationTypes,
  TeamAskChannels,
  TypeChannels,
  UserChannelsEnabled,
  UserNotificationSettingsInterface,
  userNotificationSettingsSchema,
} from "shared/validators";
import { MakeModelClass } from "./BaseModel";

export const DEFAULT_USER_CHANNELS: UserChannelsEnabled = {
  email: true,
  "slack-dm": true,
};

const BaseClass = MakeModelClass({
  schema: userNotificationSettingsSchema,
  pKey: ["userId", "organization"] as const,
  collectionName: "usernotificationsettings",
  defaultValues: {
    typeChannels: [],
    muted: [],
    channelsEnabled: DEFAULT_USER_CHANNELS,
    teamAsks: [],
  },
});

export type UserNotificationSettingsView = Pick<
  UserNotificationSettingsInterface,
  "typeChannels" | "muted" | "channelsEnabled" | "teamAsks"
>;

export class UserNotificationSettingsModel extends BaseClass {
  // Rows written before the master switches existed have every channel on.
  // Choices for retired types (e.g. reviews.rerequested) are dropped.
  protected migrate(legacy: unknown): UserNotificationSettingsInterface {
    const doc = legacy as UserNotificationSettingsInterface;
    const known = new Set<string>(notificationTypes);
    return {
      ...doc,
      typeChannels: (doc.typeChannels ?? []).filter((t) => known.has(t.type)),
      channelsEnabled: { ...DEFAULT_USER_CHANNELS, ...doc.channelsEnabled },
    };
  }

  protected canRead(doc: UserNotificationSettingsInterface): boolean {
    return !!this.context.userId && doc.userId === this.context.userId;
  }
  protected canCreate(doc: UserNotificationSettingsInterface): boolean {
    return this.canRead(doc);
  }
  protected canUpdate(existing: UserNotificationSettingsInterface): boolean {
    return this.canRead(existing);
  }
  protected canDelete(doc: UserNotificationSettingsInterface): boolean {
    return this.canRead(doc);
  }

  public async getMine(): Promise<UserNotificationSettingsView> {
    const doc = this.context.userId
      ? await this._findOne({ userId: this.context.userId })
      : null;
    return {
      typeChannels: doc?.typeChannels ?? [],
      muted: doc?.muted ?? [],
      channelsEnabled: doc?.channelsEnabled ?? DEFAULT_USER_CHANNELS,
      teamAsks: doc?.teamAsks ?? [],
    };
  }

  // Single atomic upsert so concurrent writers cannot collide on the key.
  public async setMine(update: {
    typeChannels?: TypeChannels[];
    channelsEnabled?: UserChannelsEnabled;
    teamAsks?: TeamAskChannels[];
  }): Promise<void> {
    if (!this.context.userId) return;
    const now = new Date();
    const $set: Record<string, unknown> = { dateUpdated: now };
    if (update.typeChannels) $set.typeChannels = update.typeChannels;
    if (update.teamAsks) $set.teamAsks = update.teamAsks;
    if (update.channelsEnabled) $set.channelsEnabled = update.channelsEnabled;
    const $setOnInsert: Record<string, unknown> = {
      dateCreated: now,
      muted: [],
    };
    if (!update.typeChannels) $setOnInsert.typeChannels = [];
    if (!update.teamAsks) $setOnInsert.teamAsks = [];
    if (!update.channelsEnabled) {
      $setOnInsert.channelsEnabled = DEFAULT_USER_CHANNELS;
    }
    await this._dangerousGetCollection().updateOne(
      { organization: this.context.org.id, userId: this.context.userId },
      { $set, $setOnInsert },
      { upsert: true },
    );
  }

  // Item by item, so a mute made elsewhere in the meantime stays.
  public async changeMutes({ add, remove }: MuteChanges): Promise<void> {
    if (!this.context.userId) return;
    const collection = this._dangerousGetCollection();
    const mine = {
      organization: this.context.org.id,
      userId: this.context.userId,
    };
    const { muted } = await this.getMine();
    const has = (t: MutedTarget) => muted.some((m) => isEqual(m, t));
    const gone = remove.filter(has);
    const fresh = add.filter((t) => !has(t));
    const now = new Date();
    if (gone.length) {
      const $pull: UpdateFilter<UserNotificationSettingsInterface> = {
        muted: { $in: gone },
      };
      await collection.updateOne(mine, { $pull, $set: { dateUpdated: now } });
    }
    if (fresh.length) {
      await collection.updateOne(
        mine,
        {
          $addToSet: { muted: { $each: fresh } },
          $set: { dateUpdated: now },
          $setOnInsert: {
            dateCreated: now,
            typeChannels: [],
            teamAsks: [],
            channelsEnabled: DEFAULT_USER_CHANNELS,
          },
        },
        { upsert: true },
      );
    }
  }

  // Pipeline readers: the job routes for other users, so no user is behind it.
  public async dangerousGetForUsers(userIds: string[]) {
    if (!userIds.length) return [];
    return this._find(
      { userId: { $in: userIds } },
      { bypassReadPermissionChecks: true },
    );
  }

  public async dangerousGetTeamOptIns(teamIds: string[]) {
    if (!teamIds.length) return [];
    return this._find(
      {
        teamAsks: {
          $elemMatch: {
            teamId: { $in: teamIds },
            "channels.0": { $exists: true },
          },
        },
      },
      { bypassReadPermissionChecks: true },
    );
  }
}
