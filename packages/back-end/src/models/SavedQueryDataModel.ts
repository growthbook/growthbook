import { omit } from "lodash";
import { UpdateProps } from "shared/types/base-model";
import { SavedQuery, savedQueryValidator } from "shared/validators";
import { chartTypeSupportsAnchorYAxisToZero } from "shared/enterprise";
import { getCollection } from "back-end/src/util/mongo.util";
import { getOrgProductAnalyticsRetentionCutoff } from "back-end/src/util/productAnalyticsRetention";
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
    { fields: { organization: 1, dateLastRan: 1 } },
  ],
});

type UpdateOneArgs = Parameters<InstanceType<typeof BaseClass>["_updateOne"]>;

type UpdateOneOptions = Omit<NonNullable<UpdateOneArgs[2]>, "writeOptions"> & {
  writeOptions?: undefined;
};

export class SavedQueryDataModel extends BaseClass {
  // Reads mask expired rows (see migrate), so an update diffs against that
  // masked view: results equal to it would be skipped as unchanged, leaving the
  // old rows stored under a fresh dateLastRan. So a save over a masked doc
  // always writes its results, keeps the expired marker unless the update sets
  // its own, and only lands if no run has replaced the results since the read.
  // A save from a newer run carries fresh results, so overlapping runs both land.
  protected async _updateOne(
    doc: UpdateOneArgs[0],
    updates: UpdateOneArgs[1],
    options?: UpdateOneOptions,
  ) {
    if (!doc.resultsExpiredAt || !("results" in updates)) {
      return super._updateOne(doc, updates, options);
    }
    const freshRun =
      !!updates.dateLastRan &&
      (!doc.dateLastRan || new Date(updates.dateLastRan) > doc.dateLastRan);
    return super._updateOne(
      // Diffed without these, so the update always writes both
      omit(doc, ["results", "resultsExpiredAt"]) as SavedQuery,
      {
        resultsExpiredAt: doc.resultsExpiredAt,
        ...updates,
      },
      freshRun
        ? options
        : {
            ...options,
            guard: { ...options?.guard, dateLastRan: doc.dateLastRan },
          },
    );
  }

  public static async dangerousCountExpiredResultsForOrgs(
    organizations: string[],
    cutoff: Date,
  ): Promise<number> {
    return getCollection(COLLECTION_NAME).countDocuments({
      organization: { $in: organizations },
      dateLastRan: { $lt: cutoff },
      "results.results.0": { $exists: true },
    });
  }

  // Raw writes on purpose: no audit event and no dateUpdated change. Keeps an
  // empty results.results array because the UI reads it directly.
  public static async dangerousClearExpiredResultsForOrgs(
    organizations: string[],
    cutoff: Date,
    limit: number,
  ): Promise<number> {
    const collection = getCollection(COLLECTION_NAME);
    const filter = {
      organization: { $in: organizations },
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
    const cutoff = getOrgProductAnalyticsRetentionCutoff(this.context.org);
    if (
      cutoff &&
      doc.results?.results?.length &&
      doc.dateLastRan &&
      doc.dateLastRan < cutoff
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
