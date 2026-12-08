import { UpdateProps } from "shared/types/base-model";
import { SavedQuery, savedQueryValidator } from "shared/validators";
import { chartTypeSupportsAnchorYAxisToZero } from "shared/enterprise";
import { getCollection } from "back-end/src/util/mongo.util";
import { getProductAnalyticsRetentionCutoff } from "back-end/src/util/productAnalyticsRetention";
import { savedQueryAuditDetails } from "back-end/src/models/AuditModel";
import { MakeModelClass } from "./BaseModel";

const COLLECTION_NAME = "savedqueries";

const BaseClass = MakeModelClass({
  schema: savedQueryValidator,
  collectionName: COLLECTION_NAME,
  idPrefix: "sq_",
  auditLog: {
    entity: "savedQuery",
    createEvent: "savedQuery.create",
    updateEvent: "savedQuery.update",
    deleteEvent: "savedQuery.delete",
    toAuditDetails: savedQueryAuditDetails,
  },
  globallyUniquePrimaryKeys: false,
  additionalIndexes: [
    {
      fields: {
        organization: 1,
        dateCreated: -1,
      },
    },
    { fields: { dateLastRan: 1 } },
  ],
});

type BaseUpdateArgs = Parameters<InstanceType<typeof BaseClass>["update"]>;
type BaseUpdateByIdArgs = Parameters<
  InstanceType<typeof BaseClass>["updateById"]
>;

export class SavedQueryDataModel extends BaseClass {
  // Reads mask expired rows (see migrate), so an update diffs against that
  // masked view: new results equal to it would be skipped as unchanged and the
  // stored rows kept, then shown again once dateLastRan is fresh. Clearing the
  // stored rows first keeps the store in line with what was compared.
  private async clearMaskedRows(
    existing: SavedQuery | null,
    updates: BaseUpdateArgs[1],
  ) {
    if (!existing?.resultsExpiredAt || !("results" in updates)) return;
    await getCollection(COLLECTION_NAME).updateOne(
      { organization: this.context.org.id, id: existing.id },
      // Keep the marker migrate set in memory, or the emptied rows read as a
      // run with no results. An update's own resultsExpiredAt still wins.
      {
        $set: {
          "results.results": [],
          resultsExpiredAt: existing.resultsExpiredAt,
        },
      },
    );
  }

  public async update(
    existing: SavedQuery,
    updates: BaseUpdateArgs[1],
    writeOptions?: undefined,
    options?: BaseUpdateArgs[3],
  ) {
    await this.clearMaskedRows(existing, updates);
    return super.update(existing, updates, writeOptions, options);
  }

  public async updateById(
    id: string,
    updates: BaseUpdateByIdArgs[1],
    writeOptions?: undefined,
  ) {
    if ("results" in updates) {
      await this.clearMaskedRows(await this.getById(id), updates);
    }
    return super.updateById(id, updates, writeOptions);
  }

  public static async dangerousCountExpiredResultsFromAllOrgs(
    cutoff: Date,
  ): Promise<number> {
    return getCollection(COLLECTION_NAME).countDocuments({
      dateLastRan: { $lt: cutoff },
      "results.results.0": { $exists: true },
    });
  }

  // Raw writes on purpose: no audit event and no dateUpdated change. Keeps an
  // empty results.results array because the UI reads it directly.
  public static async dangerousClearExpiredResultsFromAllOrgs(
    cutoff: Date,
    limit: number,
  ): Promise<number> {
    const collection = getCollection(COLLECTION_NAME);
    const filter = {
      dateLastRan: { $lt: cutoff },
      "results.results.0": { $exists: true },
    };
    const docs = await collection
      .find(filter, { projection: { _id: 1 }, limit })
      .toArray();
    if (!docs.length) return 0;
    const res = await collection.updateMany(
      { ...filter, _id: { $in: docs.map((d) => d._id) } },
      { $set: { "results.results": [], resultsExpiredAt: new Date() } },
    );
    return res.modifiedCount;
  }

  protected migrate(legacyDoc: unknown): SavedQuery {
    const doc = legacyDoc as SavedQuery;

    // Past retention reads as removed, even before the job clears it
    if (
      doc.results?.results?.length &&
      doc.dateLastRan &&
      doc.dateLastRan < getProductAnalyticsRetentionCutoff()
    ) {
      doc.results = { ...doc.results, results: [] };
      doc.resultsExpiredAt = doc.resultsExpiredAt ?? new Date();
    }

    // Migrate anchorYAxisToZero for line and scatter charts
    if (doc.dataVizConfig && Array.isArray(doc.dataVizConfig)) {
      doc.dataVizConfig = doc.dataVizConfig.map((config) => {
        if (!chartTypeSupportsAnchorYAxisToZero(config.chartType)) {
          // If the chart type doesn't support display settings, return the config as is
          return config;
        }

        const configWithDisplaySettings = config as typeof config & {
          displaySettings?: {
            anchorYAxisToZero?: boolean;
          };
        };
        const displaySettings = configWithDisplaySettings.displaySettings;

        // Ensure anchorYAxisToZero exists and is a boolean (default to true)
        const needsMigration =
          !displaySettings ||
          typeof displaySettings.anchorYAxisToZero !== "boolean";

        if (needsMigration) {
          return {
            ...config,
            displaySettings: {
              ...(displaySettings || {}),
              anchorYAxisToZero: true,
            },
          } as typeof config;
        }

        return config;
      });
    }

    return doc;
  }

  protected canRead(doc: SavedQuery): boolean {
    const { datasource } = this.getForeignRefs(doc);
    return this.context.permissions.canViewSqlExplorerQueries({
      projects: datasource?.projects || [],
    });
  }
  protected canCreate(doc: SavedQuery): boolean {
    const { datasource } = this.getForeignRefs(doc);
    if (!datasource) {
      throw new Error("Datasource not found");
    }
    return this.context.permissions.canRunSqlExplorerQueries({
      projects: datasource?.projects || [],
    });
  }
  protected canUpdate(
    existing: SavedQuery,
    updates: UpdateProps<SavedQuery>,
  ): boolean {
    // Always get the datasource from the existing object
    const { datasource: existingDatasource } = this.getForeignRefs(existing);
    if (!existingDatasource) {
      throw new Error("Existing datasource not found");
    }

    // Get the datasource from the combined object
    const { datasource: newDatasource = existingDatasource } =
      this.getForeignRefs({
        ...existing,
        ...updates,
      });

    if (!newDatasource) {
      throw new Error("New datasource not found");
    }

    return this.context.permissions.canUpdateSqlExplorerQueries(
      {
        projects: existingDatasource.projects || [],
      },
      {
        projects: newDatasource.projects || [],
      },
    );
  }
  protected canDelete(doc: SavedQuery): boolean {
    const { datasource } = this.getForeignRefs(doc);
    return this.context.permissions.canDeleteSqlExplorerQueries({
      projects: datasource?.projects || [],
    });
  }
}
