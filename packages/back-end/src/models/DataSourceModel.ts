import mongoose from "mongoose";
import uniqid from "uniqid";
import { cloneDeep, isEqual, isNull, omit, omitBy } from "lodash";
import { MANAGED_WAREHOUSE_EVENTS_FACT_TABLE_ID } from "shared/constants";
import { getDataSourceSqlDialect } from "shared/dialects";
import {
  DataRegion,
  findEventForwarderManagedViolation,
  getExposureQueryProjectScopeError,
  getExposureQueryProjectScopeViolations,
  isEventForwarderManaged,
  isManagedWarehouseAwaitingProvisioning,
  knownDataSourceParams,
  findNewDuplicateUserIdTypeName,
  getExposureQueryIdentifierTypes,
  findColumnsNeedingQuotes,
  findFeatureUsageColumnsNeedingQuotes,
  getFeatureUsageJsonFieldError,
  getColumnsNeedingQuotesMessage,
  resolveAnalysisIdentifierType,
  parseOptionalInt,
} from "shared/util";
import {
  applyDerivedExposureDimensionSettings,
  omitUnconfirmedExposureDimensionSettings,
  orderByExposureQueryColumns,
} from "shared/experiments";
import {
  DataSourceInterface,
  DataSourceParams,
  DataSourcePipelineSettings,
  DataSourceSettings,
  DataSourceType,
  ExposureQuery,
  GrowthbookClickhouseDataSource,
} from "shared/types/datasource";
import { GoogleAnalyticsParams } from "shared/types/integrations/googleanalytics";
import { ApiDataSource } from "shared/validators";
import { getOauth2Client } from "back-end/src/integrations/GoogleAnalytics";
import {
  decryptDataSourceParams,
  encryptParams,
  getSourceIntegrationObject,
  testDataSourceConnection,
  testQueryValidity,
  testFeatureUsageQueryValidity,
} from "back-end/src/services/datasource";
import {
  usingFileConfig,
  getConfigDatasources,
} from "back-end/src/init/config";
import { upgradeDatasourceObject } from "back-end/src/util/migrations";
import { closeMssqlPool } from "back-end/src/util/mssqlPoolManager";
import { queueCreateInformationSchema } from "back-end/src/jobs/createInformationSchema";
import { getNextVerifyServerCert } from "back-end/src/services/postgres";
import { IS_CLOUD } from "back-end/src/util/secrets";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";
import { logger } from "back-end/src/util/logger";
import {
  ensureIndexOnce,
  getCollection,
  isDuplicateKeyError,
  isDuplicateKeyErrorForIndex,
} from "back-end/src/util/mongo.util";
import { deleteClickhouseUser } from "back-end/src/services/licenseServerManagedClickhouse";
import { createModelAuditLogger } from "back-end/src/services/audit";
import { syncEventForwarderAfterDatasourceDeleted } from "back-end/src/services/eventForwarder/datasourceLifecycle";
import { deleteEventForwarderEventsFactTableForDatasource } from "back-end/src/services/eventForwarder/factTable";
import { getClaimedEventForwarderEnvironments } from "back-end/src/services/eventForwarder/config";
import { deleteFactTable, getFactTable } from "./FactTableModel";
import {
  definitionsScope,
  touchDefinitionsVersion,
} from "./DefinitionsVersionModel";

const dataSourceAuditConfig = {
  entity: "datasource",
  createEvent: "datasource.create",
  updateEvent: "datasource.update",
  deleteEvent: "datasource.delete",
  detailsAllowlist: [
    "id",
    "name",
    "description",
    "organization",
    "dateCreated",
    "dateUpdated",
    "type",
    "projects",
    "environments",
    "settings",
  ],
} as const;

const audit = createModelAuditLogger(dataSourceAuditConfig);

const dataSourceSchema = new mongoose.Schema<DataSourceDocument>({
  id: String,
  name: String,
  description: String,
  organization: {
    type: String,
    index: true,
  },
  dateCreated: Date,
  dateUpdated: Date,
  type: { type: String, index: true },
  params: String,
  projects: {
    type: [String],
    index: true,
  },
  environments: [String],
  settings: {},
  verifyServerCert: Boolean,
});
dataSourceSchema.index({ id: 1, organization: 1 }, { unique: true });
// Managed Warehouse recreate state isn't part of the datasource and is written
// outside this schema: `recreateRequest` by super admins, `recreateStatus` and
// the lock's `lockOwner` by the license server. Only the admin endpoints read
// them (services/managedWarehouseRecreate). Likewise `migrationFailure`, which
// the migration job writes (jobs/migrateManagedWarehouse).
dataSourceSchema.set("toJSON", {
  transform: (doc, ret) => {
    delete ret.recreateRequest;
    delete ret.recreateStatus;
    delete ret.lockOwner;
    delete ret.migrationFailure;
    return ret;
  },
});

// At most one Managed Warehouse per org. Partial so other datasource types
// stay unconstrained. exists() is the fast path; this index closes the race
// where two creates both pass that check.
const MANAGED_WAREHOUSE_INDEX = "uniqueManagedWarehousePerOrg";
const MANAGED_WAREHOUSE_EXISTS_ERROR =
  "Your organization already has a Managed Warehouse. Only one is allowed per organization.";
const managedWarehouseUniquenessIndex = {
  name: MANAGED_WAREHOUSE_INDEX,
  unique: true,
  partialFilterExpression: { type: "growthbook_clickhouse" },
} as const;
dataSourceSchema.index({ organization: 1 }, managedWarehouseUniquenessIndex);
type DataSourceDocument = mongoose.Document & DataSourceInterface;

const DataSourceModel = mongoose.model<DataSourceInterface>(
  "DataSource",
  dataSourceSchema,
);

function toInterface(doc: DataSourceDocument): DataSourceInterface {
  return upgradeDatasourceObject(doc.toJSON());
}

export async function getInstallationDatasources(): Promise<
  DataSourceInterface[]
> {
  if (IS_CLOUD) {
    throw new Error("Cannot get all installation data sources in cloud mode");
  }
  if (usingFileConfig()) {
    // We don't need the correct organization part of the response so passing "".
    return getConfigDatasources("");
  }
  const docs: DataSourceDocument[] = await DataSourceModel.find();
  return docs.map(toInterface);
}

export async function getDataSourcesByOrganization(
  context: ReqContext | ApiReqContext,
): Promise<DataSourceInterface[]> {
  // If using config.yml, immediately return the list from there
  if (usingFileConfig()) {
    return getConfigDatasources(context.org.id);
  }

  const docs: DataSourceDocument[] = await DataSourceModel.find({
    organization: context.org.id,
  });

  const datasources = docs.map(toInterface);

  return datasources.filter((ds) =>
    context.permissions.canReadMultiProjectResource(ds.projects),
  );
}

// Unfiltered by project permissions - none of this is sensitive on its own, and
// gating it on datasource read permissions means users without access to the
// Managed Warehouse/Event Forwarder datasource would get an incorrect region for
// the SDK setup snippets and be offered to set up a second one.
export async function getEventPipelineStatusForOrganization(
  context: ReqContext | ApiReqContext,
): Promise<{
  eventIngestorRegion: DataRegion | undefined;
  hasManagedWarehouse: boolean;
  hasEventForwarder: boolean;
  eventForwarderEnvironments: ReturnType<
    typeof getClaimedEventForwarderEnvironments
  >;
}> {
  const datasources = usingFileConfig()
    ? getConfigDatasources(context.org.id)
    : (await DataSourceModel.find({ organization: context.org.id })).map(
        toInterface,
      );

  const managedWarehouse = datasources.find(
    (d): d is GrowthbookClickhouseDataSource =>
      d.type === "growthbook_clickhouse",
  );
  const forwarderConfigs =
    await context.models.eventForwarderConfigs.getAllBypassingReadPermissions();

  return {
    eventIngestorRegion: managedWarehouse
      ? managedWarehouse.settings?.region
      : forwarderConfigs.find((c) => c.region)?.region,
    hasManagedWarehouse: !!managedWarehouse,
    hasEventForwarder: forwarderConfigs.length > 0,
    eventForwarderEnvironments:
      getClaimedEventForwarderEnvironments(forwarderConfigs),
  };
}

// WARNING: This does not restrict by organization
export async function _dangerourslyGetAllDatasourcesByOrganizations(
  organizations: string[],
): Promise<DataSourceInterface[]> {
  const docs: DataSourceDocument[] = await DataSourceModel.find({
    organization: { $in: organizations },
  });

  return docs.map(toInterface);
}

export async function getGrowthbookDatasource(context: ReqContext) {
  const orgId = context.org.id;
  const doc: DataSourceDocument | null = await DataSourceModel.findOne({
    type: "growthbook_clickhouse",
    organization: orgId,
  });

  if (!doc) return null;

  const datasource = toInterface(doc);

  return context.permissions.canReadMultiProjectResource(datasource.projects)
    ? datasource
    : null;
}

// WARNING: bypasses project-read permission. System-only (managed-warehouse sync):
// the acting user may lack project read, and a checked lookup would silently desync.
export async function dangerouslyGetGrowthbookDatasourceBypassPermission(
  context: ReqContext | ApiReqContext,
): Promise<DataSourceInterface | null> {
  const doc: DataSourceDocument | null = await DataSourceModel.findOne({
    type: "growthbook_clickhouse",
    organization: context.org.id,
  });
  return doc ? toInterface(doc) : null;
}

/**
 * WARNING: bypasses project-read permission. Validation-only: a caller who may
 * edit a selection can still lack read access to its data source (reading
 * needs one of its projects), and the selection must be checked anyway. Never
 * return the result to the user.
 */
export async function dangerouslyGetDataSourceByIdBypassPermission(
  context: ReqContext | ApiReqContext,
  id: string,
): Promise<DataSourceInterface | null> {
  if (usingFileConfig()) {
    return (
      getConfigDatasources(context.org.id).find((d) => d.id === id) ?? null
    );
  }
  const doc: DataSourceDocument | null = await DataSourceModel.findOne({
    id,
    organization: context.org.id,
  });
  return doc ? toInterface(doc) : null;
}

export async function getDataSourceById(
  context: ReqContext | ApiReqContext,
  id: string,
) {
  if (id && typeof id !== "string") return null;
  // If using config.yml, immediately return the from there
  if (usingFileConfig()) {
    return (
      getConfigDatasources(context.org.id).filter((d) => d.id === id)[0] || null
    );
  }

  const doc: DataSourceDocument | null = await DataSourceModel.findOne({
    id,
    organization: context.org.id,
  });

  if (!doc) return null;

  const datasource = toInterface(doc);

  return context.permissions.canReadMultiProjectResource(datasource.projects)
    ? datasource
    : null;
}

// Whether it exists at all, readable or not: a reference to a deleted one
// shouldn't read as restricted.
export async function dataSourceExists(
  context: ReqContext | ApiReqContext,
  id: string,
): Promise<boolean> {
  if (usingFileConfig()) {
    return getConfigDatasources(context.org.id).some((d) => d.id === id);
  }
  return !!(await DataSourceModel.exists({ id, organization: context.org.id }));
}

export async function getDataSourcesByIds(
  context: ReqContext | ApiReqContext,
  ids: string[],
) {
  const datasources = usingFileConfig()
    ? getConfigDatasources(context.org.id).filter((d) => ids.includes(d.id))
    : (
        await DataSourceModel.find({
          id: { $in: ids },
          organization: context.org.id,
        })
      ).map((doc: DataSourceDocument) => toInterface(doc));

  return datasources.filter((datasource) =>
    context.permissions.canReadMultiProjectResource(datasource.projects),
  );
}

export async function removeProjectFromDatasources(
  project: string,
  organization: string,
) {
  await DataSourceModel.updateMany(
    { organization, projects: project },
    { $pull: { projects: project }, $set: { dateUpdated: new Date() } },
  );

  // Also drop the project from assignment query scopes; a stale reference left
  // behind would fail the scope check on the next data source save. A separate
  // update, since `$[]` errors on data sources without an exposure array.
  await DataSourceModel.updateMany(
    { organization, "settings.queries.exposure.projects": project },
    {
      $pull: { "settings.queries.exposure.$[].projects": project },
      $set: { dateUpdated: new Date() },
    },
  );

  await touchDefinitionsVersion(organization);
}

export async function deleteDatasource(
  context: ReqContext | ApiReqContext,
  datasource: DataSourceInterface,
) {
  if (usingFileConfig()) {
    throw new Error("Cannot delete. Data sources managed by config.yml");
  }
  await syncEventForwarderAfterDatasourceDeleted(context, datasource);

  // Event forwarder managed artifacts (Events fact table, exposure queries,
  // feature usage queries) are only removed when the datasource is deleted.
  // Disconnecting the forwarder alone does not delete them.
  try {
    await deleteEventForwarderEventsFactTableForDatasource(context, datasource);
  } catch (e) {
    logger.error(e, "Error deleting event forwarder Events fact table");
  }

  if (datasource.type === "growthbook_clickhouse") {
    if (!isManagedWarehouseAwaitingProvisioning(datasource)) {
      await deleteClickhouseUser(context.org.id);
    }

    // Also delete the main events fact table
    try {
      const ft = await getFactTable(
        context,
        MANAGED_WAREHOUSE_EVENTS_FACT_TABLE_ID,
      );
      if (ft) {
        await deleteFactTable(context, ft, { bypassManagedByCheck: true });
      }
    } catch (e) {
      logger.error(e, "Error deleting clickhouse events fact table");
    }
  }
  await DataSourceModel.deleteOne({
    id: datasource.id,
    organization: context.org.id,
  });
  context.forgetDataSourceRefs();

  // Eviction is synchronous; socket teardown can take up to the driver's
  // connect timeout, so don't make the request wait on it
  void closeMssqlPool(datasource.id);

  await audit.logDelete(context, datasource);
  await touchDefinitionsVersion(
    context.org.id,
    definitionsScope(datasource.projects),
  );
}

/**
 * Deletes data sources where the provided project is the only project of that data source.
 * Runs event-forwarder teardown per datasource before removal so license-server state is not orphaned.
 */
export async function projectHasDataSources(
  organizationId: string,
  projectId: string,
): Promise<boolean> {
  return !!(await DataSourceModel.exists({
    organization: organizationId,
    projects: [projectId],
  }));
}

export async function deleteAllDataSourcesForAProject({
  context,
  projectId,
  organizationId,
}: {
  context: ReqContext | ApiReqContext;
  projectId: string;
  organizationId: string;
}) {
  if (usingFileConfig()) {
    throw new Error("Cannot delete. Data sources managed by config.yml");
  }

  const docs = await DataSourceModel.find({
    organization: organizationId,
    projects: [projectId],
  });

  for (const doc of docs) {
    const datasource = toInterface(doc);
    await syncEventForwarderAfterDatasourceDeleted(context, datasource);
  }

  await DataSourceModel.deleteMany({
    organization: organizationId,
    projects: [projectId],
  });

  for (const doc of docs) {
    void closeMssqlPool(doc.id);
  }
  // Only datasources whose sole project is projectId are deleted here, so only
  // that project's readers are affected.
  await touchDefinitionsVersion(organizationId, definitionsScope([projectId]));
}

// Identifier type names become warehouse column aliases, so two names differing
// only in case would collide as one column.
function assertUniqueUserIdTypeNames(
  settings: DataSourceSettings | undefined,
  existing?: DataSourceSettings,
): void {
  if (!settings?.userIdTypes?.length) {
    return;
  }
  const duplicate = findNewDuplicateUserIdTypeName(
    existing?.userIdTypes ?? [],
    settings.userIdTypes,
  );
  if (duplicate) {
    throw new Error(
      `The identifier type ${duplicate} already exists (names are case-insensitive)`,
    );
  }
}

// Managed records have no Edit or Delete in the UI; this is what holds the line
// for direct API calls and stale browser tabs.
function assertEventForwarderManagedRecordsIntact(
  updated: DataSourceSettings | undefined,
  existing: DataSourceSettings | undefined,
): void {
  const violation =
    findEventForwarderManagedViolation({
      before: existing?.userIdTypes,
      after: updated?.userIdTypes,
      identify: (record) => record.userIdType,
      label: "identifier type",
    }) ??
    findEventForwarderManagedViolation({
      before: existing?.queries?.exposure,
      after: updated?.queries?.exposure,
      identify: (record) => record.id,
      label: "experiment assignment query",
    }) ??
    findEventForwarderManagedViolation({
      before: existing?.queries?.featureUsage,
      after: updated?.queries?.featureUsage,
      identify: (record) => record.id,
      label: "feature usage query",
      // Feature Diagnostics settings, which GrowthBook's rebuilds keep
      editable: ["liveRefresh", "cacheMinutes"],
    });

  if (violation) {
    throw new Error(violation);
  }
}

/** Project names are only looked up once a save is rejected. */
async function assertExposureQueriesWithinProjectScope(
  context: ReqContext | ApiReqContext,
  exposureQueries: ExposureQuery[],
  datasourceProjects: string[],
  /** The data source's projects before this save, when it changes them. */
  previousDatasourceProjects?: string[],
) {
  const violations = getExposureQueryProjectScopeViolations(
    exposureQueries,
    datasourceProjects,
  );
  if (!violations.length) return;
  const projects = await context.models.projects.getByIds([
    ...new Set(violations.flatMap((v) => v.projects)),
  ]);
  throw new Error(
    getExposureQueryProjectScopeError(violations, {
      projectNames: new Map(projects.map((p) => [p.id, p.name])),
      previousDatasourceProjects,
    }),
  );
}

export async function createDataSource(
  context: ReqContext,
  name: string,
  type: DataSourceType,
  params: DataSourceParams,
  settings: DataSourceSettings,
  id?: string,
  description: string = "",
  projects?: string[],
  environments?: string[],
) {
  if (usingFileConfig()) {
    throw new Error("Cannot add. Data sources managed by config.yml");
  }
  params = knownDataSourceParams(type, params);

  // Unfiltered by project permissions so a Managed Warehouse the user can't
  // read still counts.
  if (type === "growthbook_clickhouse") {
    await ensureIndexOnce(
      getCollection("datasources"),
      { organization: 1 },
      managedWarehouseUniquenessIndex,
    );
    if (
      await DataSourceModel.exists({
        organization: context.org.id,
        type: "growthbook_clickhouse",
      })
    ) {
      throw new Error(MANAGED_WAREHOUSE_EXISTS_ERROR);
    }
  }

  id = id || uniqid("ds_");
  projects = projects || [];

  if (type === "google_analytics") {
    const oauth2Client = getOauth2Client();
    const { tokens } = await oauth2Client.getToken(
      (params as GoogleAnalyticsParams).refreshToken,
    );
    (params as GoogleAnalyticsParams).refreshToken = tokens.refresh_token || "";
  }

  const datasource: DataSourceInterface = {
    id,
    name,
    description,
    organization: context.org.id,
    type,
    settings,
    dateCreated: new Date(),
    dateUpdated: new Date(),
    params: encryptParams(params),
    projects,
    verifyServerCert: getNextVerifyServerCert(type, {}, params, null),
    ...(environments?.length
      ? { environments: [...new Set(environments)] }
      : {}),
  };

  const skipManagedWarehouseConnection =
    isManagedWarehouseAwaitingProvisioning(datasource);

  if (!skipManagedWarehouseConnection) {
    await testDataSourceConnection(context, datasource);
  }

  // Add any missing exposure query ids and validate every query
  settings = await validateExposureQueriesAndAddMissingIds(
    context,
    datasource,
    settings,
    "all",
    false,
    [],
  );
  // Validation returns a copy; save it, with its generated ids and errors,
  // not the settings as submitted.
  datasource.settings = settings;

  assertUniqueUserIdTypeNames(settings);
  await assertExposureQueriesWithinProjectScope(
    context,
    settings.queries?.exposure ?? [],
    projects ?? [],
  );
  validatePipelineSettingsInvariants(settings.pipelineSettings);

  let model: DataSourceDocument;
  try {
    model = (await DataSourceModel.create({
      ...datasource,
      settings: omitUnconfirmedExposureDimensionSettings(datasource.settings),
    })) as DataSourceDocument;
  } catch (error) {
    // The fixed managed-warehouse id can lose to {id, organization} instead of
    // the partial index. Either duplicate key means the org already has one.
    if (type === "growthbook_clickhouse" && isDuplicateKeyError(error)) {
      throw new Error(MANAGED_WAREHOUSE_EXISTS_ERROR);
    }
    throw error;
  }
  context.forgetDataSourceRefs();

  const integration = getSourceIntegrationObject(context, datasource);
  if (
    !skipManagedWarehouseConnection &&
    integration.getInformationSchema &&
    integration.getSourceProperties().supportsInformationSchema
  ) {
    logger.debug("queueCreateInformationSchema");
    await queueCreateInformationSchema(datasource.id, context.org.id);
  }

  const datasourceInterface = toInterface(model);
  await audit.logCreate(context, datasourceInterface);
  await touchDefinitionsVersion(
    context.org.id,
    definitionsScope(datasourceInterface.projects),
  );
  return datasourceInterface;
}

// Which exposure queries to run a live validity test against.
export type ExposureQueryValidation =
  | "changed" // only new, changed, or previously-errored queries (default)
  | "all" // every query (used on datasource create)
  | "skip"; // none — assign missing ids but don't run any test queries

// Add any missing exposure query ids and validate queries per `validation`.
export async function validateExposureQueriesAndAddMissingIds(
  context: ReqContext,
  datasource: DataSourceInterface,
  updates: Partial<DataSourceSettings>,
  validation: ExposureQueryValidation = "changed",
  skipEventForwarderManagedValidation: boolean = false,
  storedExposureQueries: ExposureQuery[] = datasource.settings.queries
    ?.exposure ?? [],
): Promise<Partial<DataSourceSettings>> {
  const updatesCopy = cloneDeep(updates);
  if (updatesCopy.queries?.exposure) {
    await Promise.all(
      updatesCopy.queries.exposure.map(async (exposure) => {
        if (!exposure.id) {
          exposure.id = uniqid("exq_");
        }
        if (exposure.postStratificationDimensions) {
          exposure.postStratificationDimensions = orderByExposureQueryColumns(
            exposure,
            [...new Set(exposure.postStratificationDimensions)],
          );
        }
        if (!exposure.userIdTypes?.length) {
          exposure.userIdTypes = [exposure.userIdType].filter(Boolean);
        }
        if (!exposure.userIdTypes.length) {
          throw new Error(
            `Experiment assignment query "${
              exposure.name || exposure.id
            }" must declare at least one identifier type`,
          );
        }
        const quotedColumns = findColumnsNeedingQuotes(
          exposure,
          getDataSourceSqlDialect(datasource.type)?.unquotedIdentifierFold,
        );
        if (quotedColumns.length) {
          throw new Error(
            `Experiment assignment query "${
              exposure.name || exposure.id
            }": ${getColumnsNeedingQuotesMessage(quotedColumns)}`,
          );
        }
        // The legacy identifier is frozen once the query exists, so ignore
        // whatever the client echoes back.
        exposure.userIdType =
          storedExposureQueries.find((q) => q.id === exposure.id)?.userIdType ||
          exposure.userIdTypes[0];
        // Skip live validation while the warehouse can't serve queries — never
        // provisioned OR mid-migration (tables being recreated). Otherwise a
        // concurrent settings save would test-run against unavailable tables and
        // stamp a spurious error that self-heals only on the next validation.
        if (isManagedWarehouseAwaitingProvisioning(datasource)) {
          exposure.error = undefined;
          return;
        }
        if (validation === "skip") {
          return;
        }

        if (
          skipEventForwarderManagedValidation &&
          isEventForwarderManaged(exposure) &&
          validation !== "all"
        ) {
          exposure.error = undefined;
          return;
        }

        // "all" validates everything; "changed" only validates queries that are
        // new (no matching saved query), changed, or previously errored.
        let checkValidity = validation === "all";
        if (!checkValidity) {
          const existingQuery = datasource.settings.queries?.exposure?.find(
            (q) => q.id == exposure.id,
          );
          if (
            !existingQuery ||
            !isEqual(existingQuery, exposure) ||
            existingQuery.error
          ) {
            checkValidity = true;
          }
        }

        if (checkValidity) {
          const integration = getSourceIntegrationObject(context, datasource);
          exposure.error = await testQueryValidity(
            integration,
            exposure,
            context.org.settings?.testQueryDays,
          );
        }
      }),
    );
  }
  // A Managed Warehouse's feature usage query is built when it's read
  // (upgradeDatasourceObject), so a copy echoed back is neither tested nor saved
  if (
    datasource.type === "growthbook_clickhouse" &&
    updatesCopy.queries?.featureUsage
  ) {
    updatesCopy.queries = omit(updatesCopy.queries, "featureUsage");
  }
  if (updatesCopy.queries?.featureUsage) {
    await Promise.all(
      updatesCopy.queries.featureUsage.map(async (featureUsage) => {
        const quotedColumns = findFeatureUsageColumnsNeedingQuotes(
          featureUsage,
          getDataSourceSqlDialect(datasource.type)?.unquotedIdentifierFold,
        );
        if (quotedColumns.length) {
          throw new Error(
            `Feature usage query: ${getColumnsNeedingQuotesMessage(quotedColumns)}`,
          );
        }
        const jsonFieldError = getFeatureUsageJsonFieldError(featureUsage);
        if (jsonFieldError) {
          throw new Error(`Feature usage query: ${jsonFieldError}`);
        }
        if (isManagedWarehouseAwaitingProvisioning(datasource)) {
          featureUsage.error = undefined;
          return;
        }
        if (validation === "skip") {
          return;
        }

        if (
          skipEventForwarderManagedValidation &&
          isEventForwarderManaged(featureUsage) &&
          validation !== "all"
        ) {
          featureUsage.error = undefined;
          return;
        }

        let checkValidity = validation === "all";
        if (!checkValidity) {
          const existingQuery = datasource.settings.queries?.featureUsage?.find(
            (q) => q.id === featureUsage.id,
          );
          if (
            !existingQuery ||
            !isEqual(existingQuery, featureUsage) ||
            existingQuery.error
          ) {
            checkValidity = true;
          }
        }
        if (checkValidity) {
          const integration = getSourceIntegrationObject(context, datasource);
          featureUsage.error = await testFeatureUsageQueryValidity(
            integration,
            featureUsage,
            context.org.settings?.testQueryDays,
          );
        }
      }),
    );
  }
  return updatesCopy;
}

// Returns true if there are any actual changes, besides dateUpdated, from the actual datasource
export function hasActualChanges(
  datasource: DataSourceInterface,
  updates: Partial<DataSourceInterface>,
) {
  const updateKeys = Object.keys(updates).filter(
    (key) => key !== "dateUpdated",
  ) as Array<keyof DataSourceInterface>;

  return updateKeys.some((key) => !isEqual(datasource[key], updates[key]));
}

// Sanity-check pipeline settings before persisting. Mirrors the UI-level
// validation in EditDataSourcePipeline so direct API / config.yml callers
// can't save an opt-in list that snapshot planning will silently reject.
//
// We only enforce this for the new `incrementalOptInExperimentIds` path so
// existing customers updating an unrelated field on a data source with
// pre-existing (potentially non-strict) pipeline settings aren't affected.
function validatePipelineSettingsInvariants(
  pipelineSettings: DataSourcePipelineSettings | undefined,
) {
  if (!pipelineSettings) return;

  const optInCount =
    pipelineSettings.mode === "ephemeral"
      ? (pipelineSettings.incrementalOptInExperimentIds?.length ?? 0)
      : 0;
  if (optInCount === 0) return;

  if (!pipelineSettings.allowWriting) {
    throw new Error(
      "Cannot opt experiments into incremental refresh without allowWriting set to true.",
    );
  }
  if (!pipelineSettings.writeDataset) {
    throw new Error(
      "Cannot opt experiments into incremental refresh without a writeDataset configured.",
    );
  }
}

export async function updateDataSource(
  context: ReqContext | ApiReqContext,
  datasource: DataSourceInterface,
  updates: Partial<DataSourceInterface>,
  {
    skipExposureQueryValidation = false,
    forceCheckValidity = false,
    skipEventForwarderManagedValidation = false,
  }: {
    skipExposureQueryValidation?: boolean;
    forceCheckValidity?: boolean;
    skipEventForwarderManagedValidation?: boolean;
  } = {},
) {
  if (usingFileConfig()) {
    throw new Error("Cannot update. Data sources managed by config.yml");
  }

  // Check the resulting state, since narrowing projects alone can strand a
  // query. Before validation, which can run every query against the warehouse.
  if (updates.projects !== undefined || updates.settings?.queries?.exposure) {
    await assertExposureQueriesWithinProjectScope(
      context,
      (updates.settings ?? datasource.settings)?.queries?.exposure ?? [],
      updates.projects ?? datasource.projects ?? [],
      updates.projects !== undefined ? (datasource.projects ?? []) : undefined,
    );
  }
  await context.models.populations.assertDependencyProjectsChangeAllowed(
    "datasource",
    datasource,
    updates.projects,
  );

  if (updates.settings) {
    // The stored copy was read with its derived dimension settings, so a writer
    // that rebuilds its queries without them would always look changed.
    const settings = cloneDeep(updates.settings);
    applyDerivedExposureDimensionSettings(settings);
    updates.settings = await validateExposureQueriesAndAddMissingIds(
      context,
      datasource,
      settings,
      skipExposureQueryValidation
        ? "skip"
        : forceCheckValidity
          ? "all"
          : "changed",
      skipEventForwarderManagedValidation,
    );
    assertUniqueUserIdTypeNames(updates.settings, datasource.settings);
    if (!skipEventForwarderManagedValidation) {
      assertEventForwarderManagedRecordsIntact(
        updates.settings,
        datasource.settings,
      );
    }
    validatePipelineSettingsInvariants(updates.settings.pipelineSettings);
  }

  if (updates.params !== undefined) {
    let prevParams: object | null = null;
    try {
      prevParams = decryptDataSourceParams(datasource.params);
    } catch {
      // Encryption key rotation re-saves params this key can't read yet;
      // nothing about the connection changed, so keep the existing choice.
    }
    const verifyServerCert = prevParams
      ? getNextVerifyServerCert(
          datasource.type,
          prevParams,
          decryptDataSourceParams(updates.params),
          datasource.verifyServerCert,
        )
      : undefined;
    if (
      verifyServerCert !== undefined &&
      verifyServerCert !== (datasource.verifyServerCert ?? null)
    ) {
      // On the caller's object, so responses built from it show what was saved
      updates.verifyServerCert = verifyServerCert;
    }
  }

  if (!hasActualChanges(datasource, updates)) {
    return;
  }

  // Several service callers mutate `settings` without stamping dateUpdated;
  // stamp it here at the model choke point so every real change is recorded.
  updates = { ...updates, dateUpdated: new Date() };

  try {
    await DataSourceModel.updateOne(
      {
        id: datasource.id,
        organization: context.org.id,
      },
      {
        // Comparisons and the audit entry keep the derived values
        $set: updates.settings
          ? {
              ...updates,
              settings: omitUnconfirmedExposureDimensionSettings(
                updates.settings,
              ),
            }
          : updates,
      },
    );
  } catch (error) {
    if (
      (updates.type ?? datasource.type) === "growthbook_clickhouse" &&
      isDuplicateKeyErrorForIndex(error, MANAGED_WAREHOUSE_INDEX)
    ) {
      throw new Error(MANAGED_WAREHOUSE_EXISTS_ERROR);
    }
    throw error;
  }
  context.forgetDataSourceRefs();

  await audit.logUpdate(context, datasource, { ...datasource, ...updates });
  await touchDefinitionsVersion(
    context.org.id,
    definitionsScope(
      datasource.projects,
      updates.projects ?? datasource.projects,
    ),
  );
}

// Records what a query found, unless a choice was saved or the params changed
// since. Not a user edit, so no audit entry or dateUpdated bump.
export async function recordServerCertVerification(
  datasource: DataSourceInterface,
  verified: boolean,
) {
  if (usingFileConfig() || !datasource.id) return;
  const res = await DataSourceModel.updateOne(
    {
      id: datasource.id,
      organization: datasource.organization,
      params: datasource.params,
      verifyServerCert: null,
    },
    { $set: { verifyServerCert: verified } },
  );
  if (res.modifiedCount) {
    await touchDefinitionsVersion(
      datasource.organization,
      definitionsScope(datasource.projects),
    );
  }
}

// WARNING: This does not restrict by organization
// Only use for deployment-wide actions like migration scripts or superadmin tools
export async function _dangerousGetAllDatasources(): Promise<
  DataSourceInterface[]
> {
  const all: DataSourceDocument[] = await DataSourceModel.find();
  return all.map(toInterface);
}

/**
 * @param forwarderEnvironments The Event Forwarder's environments, which
 * replace the Data Source's own list when it has a forwarder.
 */
export function toDataSourceApiInterface(
  datasource: DataSourceInterface,
  forwarderEnvironments?: string[],
): ApiDataSource {
  const settings = datasource.settings;
  // As the query runner reads them; negatives are left out so a GET echo saves
  const maxConcurrentQueries = parseOptionalInt(settings?.maxConcurrentQueries);
  const queryCacheTTLMins = parseOptionalInt(settings?.queryCacheTTLMins);
  const obj: ApiDataSource = {
    id: datasource.id,
    dateCreated: datasource.dateCreated?.toISOString() || "",
    dateUpdated: datasource.dateUpdated?.toISOString() || "",
    type: datasource.type,
    name: datasource.name || "",
    description: datasource.description || "",
    projectIds: datasource.projects || [],
    environments: forwarderEnvironments ?? datasource.environments ?? [],
    identifierTypes: (settings?.userIdTypes || []).map((identifier) => ({
      id: identifier.userIdType,
      description: identifier.description || "",
    })),
    assignmentQueries: (settings?.queries?.exposure || []).map((q) => ({
      id: q.id,
      name: q.name,
      description: q.description || "",
      identifierTypes: getExposureQueryIdentifierTypes(q),
      /** What records without a stored identifier analyze on. */
      identifierType: resolveAnalysisIdentifierType(q, undefined),
      sql: q.query,
      includesNameColumns: !!q.hasNameCol,
      dimensionColumns: q.dimensions,
      error: q.error,
      projects: q.projects || [],
      ...(q.columnMapping ? { columnMapping: q.columnMapping } : {}),
    })),
    featureUsageQueries: (settings?.queries?.featureUsage || []).map((q) => ({
      id: q.id,
      description: q.description || "",
      sql: q.query,
      identifierTypes: q.userIdTypes || [],
      ...(q.columnMapping ? { columnMapping: q.columnMapping } : {}),
      managed: isEventForwarderManaged(q),
      ...(q.liveRefresh ? { liveRefresh: true } : {}),
      ...(q.cacheMinutes !== undefined ? { cacheMinutes: q.cacheMinutes } : {}),
      ...(q.error ? { error: q.error } : {}),
    })),
    identifierJoinQueries: (settings?.queries?.identityJoins || []).map(
      (q) => ({
        identifierTypes: q.ids,
        sql: q.query,
      }),
    ),
    eventTracker: settings?.schemaFormat || "custom",
    // Cleared form fields are stored as null, which an echoed PUT would reject
    ...(settings?.pipelineSettings
      ? {
          pipelineSettings: omitBy(
            settings.pipelineSettings,
            isNull,
          ) as DataSourcePipelineSettings,
        }
      : {}),
    ...(maxConcurrentQueries !== undefined && maxConcurrentQueries >= 0
      ? { maxConcurrentQueries }
      : {}),
    ...(queryCacheTTLMins !== undefined && queryCacheTTLMins >= 0
      ? { queryCacheTTLMins }
      : {}),
  };

  if (datasource.type === "mixpanel") {
    obj.mixpanelSettings = {
      viewedExperimentEventName:
        settings?.events?.experimentEvent || "$experiment_started",
      experimentIdProperty:
        settings?.events?.experimentIdProperty || "Experiment name",
      variationIdProperty:
        settings?.events?.variationIdProperty || "Variant name",
      extraUserIdProperty: settings?.events?.extraUserIdProperty || "",
    };
  }

  return obj;
}
