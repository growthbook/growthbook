import omit from "lodash/omit";
import pick from "lodash/pick";
import pickBy from "lodash/pickBy";
import uniqid from "uniqid";
import { MANAGED_WAREHOUSE_EVENTS_FACT_TABLE_ID } from "shared/constants";
import {
  assignServerIdsToAddedExposureQueries,
  getDataSourceSaveChanges,
  getEventForwarderDatasourceParams,
  getSavedQueriesSharingId,
  getEventForwarderEventsFactTableId,
} from "shared/util";
import {
  DataSourceInterface,
  DataSourceParams,
  DataSourceSettings,
  DataSourceType,
} from "shared/types/datasource";
import { GoogleAnalyticsParams } from "shared/types/integrations/googleanalytics";
import { EventForwarderConfigDraft } from "shared/types/event-forwarder";
import { QueryInterface } from "shared/types/query";
import {
  deleteDatasource,
  updateDataSource,
} from "back-end/src/models/DataSourceModel";
import { datasourceHasMetrics } from "back-end/src/models/MetricModel";
import { datasourceHasFactTables } from "back-end/src/models/FactTableModel";
import { findDimensionsByDataSource } from "back-end/src/models/DimensionModel";
import { deleteInformationSchemaById } from "back-end/src/models/InformationSchemaModel";
import { deleteInformationSchemaTablesByInformationSchemaId } from "back-end/src/models/InformationSchemaTablesModel";
import { updateQueryIfRunning } from "back-end/src/models/QueryModel";
import { getOauth2Client } from "back-end/src/integrations/GoogleAnalytics";
import {
  encryptParams,
  getIntegrationFromDatasourceId,
  getSourceIntegrationObject,
  mergeParams,
} from "back-end/src/services/datasource";
import { syncEventForwarderAfterDatasourceUpdate } from "back-end/src/services/eventForwarder/datasourceLifecycle";
import { cancelQueryAndConfirm } from "back-end/src/services/queryCancellation";
import { QUERY_CANCELLED_BY_USER_ERROR } from "back-end/src/queryRunners/QueryExecutor";
import { assertEventForwarderKeyStaysWithDestination } from "back-end/src/services/eventForwarder/config";
import { BadRequestError } from "back-end/src/util/errors";
import { getEnvironmentIdsFromOrg } from "back-end/src/util/organization.util";
import { logger } from "back-end/src/util/logger";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";

type Context = ReqContext | ApiReqContext;

/** New data sources start with Mixpanel's standard experiment event names. */
export function withDefaultEventSettings(
  settings: DataSourceSettings,
): DataSourceSettings {
  return {
    ...settings,
    events: {
      experimentEvent: "$experiment_started",
      experimentIdProperty: "Experiment name",
      variationIdProperty: "Variant name",
      ...settings.events,
    },
  };
}

/** Refuses while anything still depends on the data source. */
export async function deleteDataSourceWithChecks(
  context: Context,
  datasource: DataSourceInterface,
) {
  if (!context.permissions.canDeleteDataSource(datasource)) {
    context.permissions.throwPermissionError();
  }
  if (context.org.settings?.defaultDataSource === datasource.id) {
    throw new BadRequestError(
      "This is the default data source for your organization. You must select a new default data source in your Organization Settings before deleting this one.",
    );
  }
  // Org-wide: a dependent the caller can't read must still block the delete
  if (await datasourceHasMetrics(context, datasource.id)) {
    throw new BadRequestError(
      "Please delete all metrics tied to this datasource first.",
    );
  }
  if (
    await context.models.factMetrics.dangerousHasAnyForDatasource(datasource.id)
  ) {
    throw new BadRequestError(
      "Please delete all fact metrics tied to this datasource first.",
    );
  }
  // Deleting the data source removes its Event Forwarder and managed events tables
  if (
    await datasourceHasFactTables(context, datasource.id, [
      getEventForwarderEventsFactTableId(datasource.id),
      MANAGED_WAREHOUSE_EVENTS_FACT_TABLE_ID,
    ])
  ) {
    throw new BadRequestError(
      "Please delete all fact tables tied to this datasource first.",
    );
  }
  if (
    await context.models.segments.dangerousHasAnyForDataSource(datasource.id)
  ) {
    throw new BadRequestError(
      "Please delete all segments tied to this datasource first.",
    );
  }
  const dimensions = await findDimensionsByDataSource(
    datasource.id,
    datasource.organization,
  );
  if (dimensions.length > 0) {
    throw new BadRequestError(
      "Please delete all dimensions tied to this datasource first.",
    );
  }
  // The app blocks this too; deleting would tear down a live event stream
  if (
    await context.models.eventForwarderConfigs.getByDatasourceIdForDatasourceCascade(
      datasource.id,
    )
  ) {
    throw new BadRequestError(
      "Please remove the Event Forwarder tied to this datasource first.",
    );
  }

  await deleteDatasource(context, datasource);

  const informationSchemaId = datasource.settings?.informationSchemaId;
  if (informationSchemaId) {
    await deleteInformationSchemaById(context.org.id, informationSchemaId);
    await deleteInformationSchemaTablesByInformationSchemaId(
      context.org.id,
      informationSchemaId,
    );
  }
}

export function assertKnownEnvironments(
  context: Context,
  environments: string[],
) {
  const known = new Set(getEnvironmentIdsFromOrg(context.org));
  const unknown = environments.filter((e) => !known.has(e));
  if (unknown.length) {
    throw new BadRequestError(`Unknown environments: ${unknown.join(", ")}.`);
  }
}

/** Each Event Forwarder's environments, by Data Source id. */
export async function getForwarderEnvironmentsByDataSource(
  context: Context,
): Promise<Map<string, string[]>> {
  // Environments aren't sensitive, like the forwarder's region
  const configs =
    await context.models.eventForwarderConfigs.getAllBypassingReadPermissions();
  return new Map(configs.map((c) => [c.datasourceId, c.environments ?? []]));
}

export type DataSourceChanges = {
  name?: string;
  description?: string;
  type?: DataSourceType;
  params?: Partial<DataSourceParams>;
  settings?: DataSourceSettings;
  projects?: string[];
  environments?: string[];
  eventForwarderConfig?: EventForwarderConfigDraft | null;
};

/**
 * Assignment queries are scoped to projects, so editing one needs the
 * permission in the projects it covers rather than in every project of the
 * data source. Anything else still needs the data source-wide permission.
 */
export function assertCanUpdateDataSource(
  context: Context,
  datasource: DataSourceInterface,
  body: { settings?: DataSourceSettings; projects?: string[] } & Record<
    string,
    unknown
  >,
) {
  const { permissions } = context;
  const { changesOtherFields, exposureQueryChanges } = getDataSourceSaveChanges(
    datasource,
    body,
  );
  if (
    changesOtherFields &&
    !permissions.canUpdateDataSourceSettings(datasource)
  ) {
    permissions.throwPermissionError();
  }

  const saved = datasource.settings?.queries?.exposure ?? [];
  const nextDatasource = { projects: body.projects ?? datasource.projects };
  for (const change of exposureQueryChanges) {
    if (
      (change.previous &&
        [
          change.previous,
          ...getSavedQueriesSharingId(saved, change.previous.id),
        ].some((q) => !permissions.canUpdateExposureQuery(q, datasource))) ||
      (change.next &&
        !permissions.canUpdateExposureQuery(change.next, nextDatasource))
    ) {
      permissions.throwPermissionError();
    }
  }
}

/**
 * Auto-generated Metrics are always filed in their data source's projects,
 * never ones the request picks, so creating them needs Metric permission
 * there, not just data source settings permission. Returns those projects.
 */
export function assertCanCreateAutoGeneratedMetrics(
  context: Context,
  datasource: Pick<DataSourceInterface, "projects">,
): string[] {
  const metricProjects = datasource.projects ?? [];
  if (!context.permissions.canCreateMetric({ projects: metricProjects })) {
    context.permissions.throwPermissionError();
  }
  return metricProjects;
}

// Written by the migration job and super admins only
const MANAGED_WAREHOUSE_MIGRATION_SETTINGS = [
  "appliedMigrationVersion",
  "desiredMigrationVersion",
  "identifiersFromAttributes",
  "migratedIdentifiers",
] as const;

/**
 * A client saves its whole copy of `settings`, which can predate a migration,
 * so a managed warehouse's migration state is taken from the stored copy.
 */
export function keepManagedWarehouseMigrationSettings(
  datasource: Pick<DataSourceInterface, "type" | "settings">,
  settings: DataSourceSettings,
): DataSourceSettings {
  if (datasource.type !== "growthbook_clickhouse") return settings;
  return {
    ...omit(settings, MANAGED_WAREHOUSE_MIGRATION_SETTINGS),
    ...pick(datasource.settings, MANAGED_WAREHOUSE_MIGRATION_SETTINGS),
  };
}

/**
 * Connection params need more permission than query settings, and are
 * re-tested before they're saved.
 */
export async function updateDataSourceWithChecks(
  context: Context,
  datasource: DataSourceInterface,
  changes: DataSourceChanges,
) {
  const { name, type, params, projects, environments, eventForwarderConfig } =
    changes;
  const clientSettings =
    changes.settings &&
    keepManagedWarehouseMigrationSettings(datasource, changes.settings);
  const settings = clientSettings?.queries?.exposure
    ? {
        ...clientSettings,
        queries: {
          ...clientSettings.queries,
          exposure: assignServerIdsToAddedExposureQueries(
            datasource.settings?.queries?.exposure ?? [],
            clientSettings.queries.exposure,
            context.permissions.canUpdateDataSourceSettings(datasource),
            () => uniqid("exq_"),
          ),
        },
      }
    : clientSettings;

  assertCanUpdateDataSource(
    context,
    datasource,
    pickBy({ ...changes, settings }, (value) => value !== undefined),
  );
  if (params && !context.permissions.canUpdateDataSourceParams(datasource)) {
    context.permissions.throwPermissionError();
  }
  // Moving it needs access to the new projects too
  if (
    projects &&
    !context.permissions.canUpdateDataSourceSettings({ projects })
  ) {
    context.permissions.throwPermissionError();
  }
  if (type && type !== datasource.type) {
    throw new BadRequestError(
      "Cannot change the type of an existing data source. Create a new one instead.",
    );
  }
  // GrowthBook manages these credentials; the app has no connection form for it
  if (params && datasource.type === "growthbook_clickhouse") {
    throw new BadRequestError(
      "The managed warehouse's connection settings can't be changed.",
    );
  }
  // Kept for the Data Source itself; one with a forwarder reads the forwarder's
  let environmentsUpdate = environments;
  if (environments) {
    const forwarder =
      await context.models.eventForwarderConfigs.getByDatasourceId(
        datasource.id,
      );
    if (forwarder) {
      // A REST client may send back what it read, which is the forwarder's list
      const current = new Set(forwarder.environments ?? []);
      const sent = new Set(environments);
      if (
        current.size !== sent.size ||
        [...sent].some((e) => !current.has(e))
      ) {
        throw new BadRequestError(
          "This Data Source's environments come from its Event Forwarder. Change them in the Event Forwarder settings.",
        );
      }
      environmentsUpdate = undefined;
    } else {
      assertKnownEnvironments(context, environments);
    }
  }
  if (eventForwarderConfig === null) {
    throw new BadRequestError(
      "Cannot remove an Event Forwarder via datasource update. Use DELETE /datasource/:id/event-forwarder instead.",
    );
  }

  const updates: Partial<DataSourceInterface> = { dateUpdated: new Date() };
  if (name) updates.name = name;
  if ("description" in changes) updates.description = changes.description;
  if (settings) updates.settings = settings;
  if (projects) updates.projects = projects;
  if (environmentsUpdate) {
    updates.environments = [...new Set(environmentsUpdate)];
  }

  // The stored type, since REST updates don't send one
  if (
    datasource.type === "google_analytics" &&
    params &&
    (params as GoogleAnalyticsParams).refreshToken
  ) {
    const { tokens } = await getOauth2Client().getToken(
      (params as GoogleAnalyticsParams).refreshToken,
    );
    (params as GoogleAnalyticsParams).refreshToken = tokens.refresh_token || "";
  }

  // Only a connection change needs re-validating
  if (params) {
    const integration = getSourceIntegrationObject(context, datasource);
    await assertEventForwarderKeyStaysWithDestination(
      context,
      datasource,
      integration.params,
      params,
      eventForwarderConfig,
    );
    mergeParams(integration, params);
    await integration.testConnection();
    updates.params = encryptParams(integration.params);
  }

  await updateDataSource(context, datasource, updates);

  const updated = { ...datasource, ...updates };
  const integration = getSourceIntegrationObject(context, updated);

  // The update is committed; a failed Event Forwarder sync records its own
  // error status, so report it as a warning rather than a failed update.
  let eventForwarderWarning: string | undefined;
  try {
    await syncEventForwarderAfterDatasourceUpdate({
      context,
      datasource: updated,
      eventForwarderConfig,
      datasourceParams: getEventForwarderDatasourceParams(
        updated.type,
        integration.params,
      ),
      didUpdateDatasourceParams: !!params,
      didSubmitPrivateKey:
        !!params && "privateKey" in params && !!params.privateKey,
    });
  } catch (e) {
    logger.error(e, "Data source updated, but Event Forwarder sync failed");
    eventForwarderWarning =
      e.message || "Event Forwarder sync failed. Please try again.";
  }

  return { updated, integration, eventForwarderWarning };
}

export async function cancelRunningQuery(
  context: Context,
  query: QueryInterface,
  cancelledBy: string,
) {
  if (query.status !== "running") {
    throw new BadRequestError("Only running queries can be cancelled");
  }
  const integration = await getIntegrationFromDatasourceId(
    context,
    query.datasource,
    true,
  );
  if (query.externalId) {
    await cancelQueryAndConfirm(
      integration,
      { externalId: query.externalId, metadata: query.externalIdMetadata },
      { datasourceId: query.datasource, queryId: query.id },
    );
  }
  const updated = await updateQueryIfRunning(context, query, {
    status: "failed",
    finishedAt: new Date(),
    error: `${QUERY_CANCELLED_BY_USER_ERROR} (${cancelledBy})`,
  });
  if (!updated) {
    throw new BadRequestError(
      "Query is no longer in running state and cannot be cancelled",
    );
  }
}
