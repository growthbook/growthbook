import omit from "lodash/omit";
import pickBy from "lodash/pickBy";
import {
  pushChannelIds,
  UserNotificationSettingsInterface,
  userNotificationSettingsSchema,
} from "shared/validators";
import { MakeModelClass } from "./BaseModel";

type UserNotificationSettingsView = Pick<
  UserNotificationSettingsInterface,
  "typeChannels" | "muted" | "channelsEnabled" | "teamAsks"
>;

const DEFAULTS: UserNotificationSettingsView = {
  typeChannels: [],
  muted: [],
  channelsEnabled: { email: true, "slack-dm": true },
  teamAsks: [],
};

const BaseClass = MakeModelClass({
  schema: userNotificationSettingsSchema,
  pKey: ["userId", "organization"] as const,
  collectionName: "usernotificationsettings",
  defaultValues: DEFAULTS,
});

export class UserNotificationSettingsModel extends BaseClass {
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
      typeChannels: doc?.typeChannels ?? DEFAULTS.typeChannels,
      muted: doc?.muted ?? DEFAULTS.muted,
      channelsEnabled: doc?.channelsEnabled ?? DEFAULTS.channelsEnabled,
      teamAsks: doc?.teamAsks ?? DEFAULTS.teamAsks,
    };
  }

  // Single atomic upsert so concurrent writers cannot collide on the key.
  public async setMine(
    update: Partial<UserNotificationSettingsView>,
  ): Promise<void> {
    if (!this.context.userId) return;
    const now = new Date();
    const given = pickBy(update);
    await this._dangerousGetCollection().updateOne(
      { organization: this.context.org.id, userId: this.context.userId },
      {
        $set: { ...given, dateUpdated: now },
        $setOnInsert: {
          ...omit(DEFAULTS, Object.keys(given)),
          dateCreated: now,
        },
      },
      { upsert: true },
    );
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
            channels: { $in: [...pushChannelIds] },
          },
        },
      },
      { bypassReadPermissionChecks: true },
    );
  }
}
