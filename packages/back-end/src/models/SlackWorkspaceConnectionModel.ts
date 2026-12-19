import {
  SlackConnectionPurpose,
  SlackWorkspaceConnectionInterface,
  slackWorkspaceConnectionSchema,
} from "shared/validators";
import {
  getCollection,
  isDuplicateKeyError,
} from "back-end/src/util/mongo.util";
import { MakeModelClass } from "./BaseModel";

const COLLECTION_NAME = "slackworkspaceconnections";

/**
 * Keep the org-scoped primary key; these removable indexes impose today's 1:1
 * policy. assertConnectionAvailable rejects conflicts before a write, and the
 * indexes only close the race between two concurrent connects. BaseModel builds
 * them in the background and logs a failure (Cosmos DB builds unique indexes
 * only on empty collections); without them, dangerousGetForTeam still refuses
 * a workspace that ends up with two connections.
 */
// Per purpose: GrowthBot and the notifications app are separate installs, so
// one org and workspace can hold one connection of each. New names, because
// an index cannot be re-created under its old name with new keys while the
// old one is being dropped.
const connectionIndexes: {
  fields: { teamId: 1; purpose: 1 } | { organization: 1; purpose: 1 };
  unique: true;
  name: string;
}[] = [
  {
    fields: { teamId: 1, purpose: 1 },
    unique: true,
    name: "slack_one_org_per_workspace_purpose",
  },
  {
    fields: { organization: 1, purpose: 1 },
    unique: true,
    name: "slack_one_workspace_per_org_purpose",
  },
];

const BaseClass = MakeModelClass({
  schema: slackWorkspaceConnectionSchema,
  collectionName: COLLECTION_NAME,
  pKey: ["teamId", "purpose"] as const,
  readonlyFields: ["purpose"],
  additionalIndexes: connectionIndexes,
  indexesToRemove: [
    "slack_one_org_per_workspace",
    "slack_one_workspace_per_org",
    // The org/pKey index before purpose joined the key, in either order.
    "teamId_1_organization_1",
    "organization_1_teamId_1",
  ],
  defaultValues: { purpose: "assistant" },
});

// Rows written before `purpose` existed are GrowthBot's, with no field stored.
export function purposeFilter(purpose: SlackConnectionPurpose) {
  return purpose === "assistant"
    ? { purpose: { $in: ["assistant", null] } }
    : { purpose };
}

type SlackWorkspaceConnectionFields = Omit<
  SlackWorkspaceConnectionInterface,
  "organization" | "teamId" | "purpose" | "dateCreated" | "dateUpdated"
>;

export class SlackWorkspaceConnectionModel extends BaseClass {
  /** Used before org resolution for signed Slack events and account consent. */
  public static async dangerousGetForTeam(
    teamId: string,
    purpose: SlackConnectionPurpose = "assistant",
  ): Promise<SlackWorkspaceConnectionInterface | null> {
    const docs = await getCollection(COLLECTION_NAME)
      .find({ teamId, ...purposeFilter(purpose) })
      .limit(2)
      .toArray();
    if (docs.length > 1) {
      throw new Error(
        "This Slack workspace has multiple GrowthBook connections. Disconnect the extra connections before continuing.",
      );
    }
    return docs[0]
      ? slackWorkspaceConnectionSchema
          .strip()
          .parse({ ...docs[0], purpose: docs[0].purpose ?? "assistant" })
      : null;
  }

  protected migrate(legacy: unknown): SlackWorkspaceConnectionInterface {
    const doc = legacy as SlackWorkspaceConnectionInterface;
    return doc.purpose ? doc : { ...doc, purpose: "assistant" };
  }

  // Legacy GrowthBot rows have no stored purpose; their writes must still match.
  protected getPrimaryKeyFilter(doc: SlackWorkspaceConnectionInterface) {
    return {
      ...super.getPrimaryKeyFilter(doc),
      ...purposeFilter(doc.purpose),
    } as ReturnType<InstanceType<typeof BaseClass>["getPrimaryKeyFilter"]>;
  }

  // GrowthBot's settings and listings never see the notifications app.
  public getAll() {
    return this._find(purposeFilter("assistant"));
  }

  public getForPurpose(purpose: SlackConnectionPurpose) {
    return this._find(purposeFilter(purpose));
  }

  // Delivery runs as the recipient, who cannot manage integrations.
  public dangerousGetForPurpose(purpose: SlackConnectionPurpose) {
    return this._find(purposeFilter(purpose), {
      bypassReadPermissionChecks: true,
    });
  }

  protected canCreate(): boolean {
    return this.context.permissions.canManageIntegrations();
  }

  protected canRead(): boolean {
    return this.context.permissions.canManageIntegrations();
  }

  protected canUpdate(): boolean {
    return this.context.permissions.canManageIntegrations();
  }

  protected canDelete(): boolean {
    return this.context.permissions.canManageIntegrations();
  }

  private async assertConnectionAvailable(
    teamId: string,
    purpose: SlackConnectionPurpose,
  ): Promise<void> {
    const collection = this._dangerousGetCollection();
    if (
      await collection.findOne({
        teamId,
        ...purposeFilter(purpose),
        organization: { $ne: this.context.org.id },
      })
    ) {
      throw new Error(
        "This Slack workspace is already connected to another GrowthBook organization. Disconnect it from that organization first.",
      );
    }
    if (
      await collection.findOne({
        organization: this.context.org.id,
        ...purposeFilter(purpose),
        teamId: { $ne: teamId },
      })
    ) {
      throw new Error(
        "This GrowthBook organization is already connected to another Slack workspace. Disconnect it before connecting a different workspace.",
      );
    }
  }

  protected async customValidation(doc: SlackWorkspaceConnectionInterface) {
    await this.assertConnectionAvailable(doc.teamId, doc.purpose);
  }

  public getByTeamId(
    teamId: string,
    purpose: SlackConnectionPurpose = "assistant",
  ): Promise<SlackWorkspaceConnectionInterface | null> {
    return this._findOne({ teamId, ...purposeFilter(purpose) });
  }

  public async upsertForTeam(
    teamId: string,
    fields: SlackWorkspaceConnectionFields,
    purpose: SlackConnectionPurpose = "assistant",
  ): Promise<SlackWorkspaceConnectionInterface> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const existing = await this.getByTeamId(teamId, purpose);
      if (existing) {
        return this._updateOne(existing, fields);
      }

      try {
        return await this._createOne({ teamId, purpose, ...fields });
      } catch (error) {
        if (!isDuplicateKeyError(error)) throw error;
        await this.assertConnectionAvailable(teamId, purpose);
      }
    }

    throw new Error(
      "Could not save the Slack workspace because it is being connected concurrently.",
    );
  }

  public async deleteForTeam(
    teamId: string,
    purpose: SlackConnectionPurpose = "assistant",
  ): Promise<boolean> {
    const existing = await this.getByTeamId(teamId, purpose);
    if (!existing) return false;
    await this._deleteOne(existing);
    return true;
  }
}
