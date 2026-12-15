import { calculateProductAnalyticsDateRange } from "shared/enterprise";
import { resolveWarehouseImportPopulation } from "shared/saved-group-warehouse-imports";
import type {
  SavedGroupWarehouseImportInterface,
  SavedGroupWarehouseImportSource,
} from "shared/validators";
import { getPopulationFactTableIds } from "shared/populations";
import { ReqContext } from "back-end/types/request";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { getFactTablesByIds } from "back-end/src/models/FactTableModel";
import {
  getQueriesByIds,
  markPendingQueriesAsFailed,
} from "back-end/src/models/QueryModel";
import { WAREHOUSE_IMPORT_STOPPED_ERROR } from "back-end/src/models/SavedGroupWarehouseImportModel";
import {
  getIntegrationFromDatasourceId,
  getSourceIntegrationObject,
} from "back-end/src/services/datasource";
import { cancelExternalJobsForQueries } from "back-end/src/services/queryCancellation";
import SqlIntegration from "back-end/src/integrations/SqlIntegration";
import { SavedGroupWarehouseImportQueryRunner } from "back-end/src/queryRunners/SavedGroupWarehouseImportQueryRunner";
import {
  deleteStagedFile,
  getRemoteSavedGroup,
  getRemoteSavedGroupForUpload,
  newStagingKey,
} from "back-end/src/services/remoteSavedGroups";
import {
  endImport,
  logImportEnded,
  logImportRefused,
  logUnrecordedImportVersion,
  MAX_RUNNING_WAREHOUSE_IMPORTS_PER_ORG,
} from "back-end/src/services/savedGroupWarehouseImports.util";
import {
  getContextForAgendaJobByOrgId,
  getContextForUserIdInOrg,
} from "back-end/src/services/organizations";
import { queueWarehouseImport } from "back-end/src/jobs/runSavedGroupWarehouseImport";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  TooManyRequestsError,
} from "back-end/src/util/errors";

/**
 * Queues importing a Population's members into a remote Saved Group as its
 * next upload version, and returns the import. The query runs later, in an
 * Agenda job. Needs the same access as a CSV upload, plus
 * permission to query the Population's Data Source.
 */
export async function startWarehouseImport(
  context: ReqContext,
  savedGroupId: string,
  source: SavedGroupWarehouseImportSource,
): Promise<SavedGroupWarehouseImportInterface> {
  // The job runs the import as whoever started it, which only works for
  // members. A super admin can open an organization they aren't in, so they
  // are refused here rather than failing once the import is queued.
  if (!context.org.members.some((m) => m.id === context.actorId)) {
    throw new ForbiddenError(
      "Only members of this organization can start a warehouse import.",
    );
  }
  const { group, savedPopulation, datasource } = await loadImportInputs(
    context,
    savedGroupId,
    source.populationId,
    source.unit,
  );
  const imports = context.models.savedGroupWarehouseImports;

  // So one organization can't fill the job queue and hold up the others.
  // shortcut: counted before the insert, so two requests at once can both
  // pass; fine for a fairness limit.
  if (
    (await failDeadImportsAndCount(context)) >=
    MAX_RUNNING_WAREHOUSE_IMPORTS_PER_ORG
  ) {
    logImportRefused(context, group.id, datasource.type);
    throw new TooManyRequestsError(
      `Your organization already has ${MAX_RUNNING_WAREHOUSE_IMPORTS_PER_ORG} warehouse imports running. Try again when one finishes.`,
    );
  }

  // Fixed now, so the import keeps the dates it was requested for.
  const dateRange = calculateProductAnalyticsDateRange(source.dateRange);
  // The count above has just failed the organization's dead imports, so a
  // running import found now is a live one.
  const record = await imports.createIfNoneRunning({
    savedGroupId: group.id,
    createdBy: context.actorId,
    source: {
      ...source,
      dateStart: dateRange.startDate.toISOString(),
      dateEnd: dateRange.endDate.toISOString(),
      populationSnapshot: savedPopulation.steps,
    },
    stagingKey: newStagingKey(context, group.id),
    fileName: `${savedPopulation.name}.csv`,
    queries: [],
    runStarted: null,
    status: "running",
    heartbeat: new Date(),
    error: null,
    memberCount: null,
    uploadVersion: null,
  });
  if (!record) {
    throw new ConflictError(
      "This Saved Group already has a warehouse import running. Try again when it finishes.",
    );
  }

  try {
    await queueWarehouseImport(context.org.id, record.id);
  } catch (e) {
    // Don't leave the group blocked by an import that will never run.
    await endImport(
      context,
      record,
      { status: "error", error: e.message },
      { datasourceType: datasource.type },
    );
    throw e;
  }
  return record;
}

/**
 * Runs a queued import, from its Agenda job. It acts as the user who started
 * it, with their permissions now, and imports the Population as it was then.
 */
export async function runWarehouseImport(
  organization: string,
  importId: string,
): Promise<void> {
  const systemContext = await getContextForAgendaJobByOrgId(organization);
  const record =
    await systemContext.models.savedGroupWarehouseImports.getById(importId);
  if (!record) return;
  // Waited in the queue past its limit, e.g. while no job process ran, or a
  // job that runs again finds the run its process started has died.
  if (await failImportIfDead(systemContext, record.id)) return;
  // Only a queued import is claimed, in one write, so of two jobs for this
  // import only one runs it. From here a process that dies leaves a running
  // import, which counts as dead in minutes, not a queued one, which takes an hour.
  const claimed =
    await systemContext.models.savedGroupWarehouseImports.claimQueued(
      record.id,
    );
  if (!claimed) return;

  const context = await getContextForUserIdInOrg(
    systemContext.org,
    record.createdBy,
  );
  if (!context) {
    await endImport(systemContext, record, {
      status: "error",
      error:
        "The user who started this import is no longer in the organization.",
    });
    return;
  }

  let datasourceType: string | undefined;
  try {
    const { group, population, integration, factTables } =
      await loadImportInputs(
        context,
        record.savedGroupId,
        record.source.populationId,
        record.source.unit,
        record.source.populationSnapshot,
      );
    datasourceType = integration.datasource.type;
    // No cache: a cached query's staged file was already handed off and deleted.
    const runner = new SavedGroupWarehouseImportQueryRunner(
      context,
      claimed,
      integration,
      false,
    );
    await runner.startAnalysis({
      population,
      factTableMap: new Map(factTables.map((f) => [f.id, f])),
      dateRange: {
        startDate: new Date(record.source.dateStart),
        endDate: new Date(record.source.dateEnd),
      },
      attributeKey: group.attributeKey,
    });
    await runner.waitForResults();
  } catch (e) {
    // Does nothing when the runner already failed the import.
    await endImport(
      context,
      record,
      { status: "error", error: e.message },
      { datasourceType },
    );
  }
}

/**
 * What an import needs, checked as the given user: the group, the Population
 * (with `steps` in place of its current ones, if given), and its Data Source.
 */
async function loadImportInputs(
  context: ReqContext,
  savedGroupId: string,
  populationId: string,
  unit: string,
  steps?: SavedGroupWarehouseImportInterface["source"]["populationSnapshot"],
) {
  const group = await getRemoteSavedGroupForUpload(context, savedGroupId);
  // The CSV header; an empty one would import ids under no attribute
  const attributeKey = group.attributeKey;
  if (!attributeKey) {
    throw new BadRequestError("Remote Saved Groups must have an attributeKey");
  }

  const loaded = await getImportPopulation(context, populationId);
  const savedPopulation = steps ? { ...loaded, steps } : loaded;

  const datasource = await getDataSourceById(
    context,
    savedPopulation.datasource,
  );
  if (!datasource) throw new NotFoundError("Data Source not found.");
  if (
    !context.permissions.canRunProductAnalyticsExplorationQueries(
      datasource,
      "population",
    )
  ) {
    context.permissions.throwPermissionError();
  }
  const integration = getSourceIntegrationObject(context, datasource, true);
  const factTables = await getFactTablesByIds(
    context,
    getPopulationFactTableIds(savedPopulation.steps),
  );
  // Checked after query permission, so its message can't reveal the Data
  // Source's links to someone who can't query it.
  const resolved = resolveWarehouseImportPopulation({
    population: savedPopulation,
    unit,
    datasource: {
      ...datasource,
      properties: integration.getSourceProperties(),
    },
    attributeKey,
    factTables,
  });
  if (!resolved.ok) throw new BadRequestError(resolved.message);
  // Only SQL Data Sources pass the check above; this tells TypeScript so
  if (!(integration instanceof SqlIntegration)) {
    throw new Error("Warehouse imports need a SQL Data Source.");
  }

  return {
    group: { ...group, attributeKey },
    savedPopulation,
    population: resolved.population,
    datasource,
    integration,
    factTables,
  };
}

/**
 * Fails the organization's running imports whose process died, and counts
 * the rest. Nothing else fails a dead import nobody polls, so without this dead
 * imports would hold the org's slots for good. Exported for tests.
 */
export async function failDeadImportsAndCount(
  context: ReqContext,
): Promise<number> {
  let live = 0;
  for (const running of await context.models.savedGroupWarehouseImports.getAllRunning()) {
    if (!(await failImportIfDead(context, running.id))) live++;
  }
  return live;
}

/**
 * An import needs read access to its Population as well as its Saved Group,
 * since it shows the Population's definition. Without it, this 404s the same
 * as a Population that doesn't exist.
 */
async function getImportPopulation(context: ReqContext, populationId: string) {
  const population = await context.models.populations.getById(populationId);
  if (!population) throw new NotFoundError("Population not found.");
  return population;
}

/**
 * One of a remote Saved Group's imports, for polling. A running import whose
 * process died is failed here, so polling it ends.
 */
export async function getWarehouseImport(
  context: ReqContext,
  savedGroupId: string,
  importId: string,
): Promise<SavedGroupWarehouseImportInterface> {
  const group = await getRemoteSavedGroup(context, savedGroupId);
  const found =
    await context.models.savedGroupWarehouseImports.getById(importId);
  if (!found || found.savedGroupId !== group.id) {
    throw new NotFoundError("Could not find that warehouse import.");
  }
  await getImportPopulation(context, found.source.populationId);
  if (found.status !== "running") return found;
  return (await failImportIfDead(context, found.id)) ?? found;
}

/**
 * Fails a running import whose process died, and cleans up after it. For
 * anyone but its runner. Returns the failed import, or null if it's alive or
 * had ended.
 */
async function failImportIfDead(
  context: ReqContext,
  importId: string,
): Promise<SavedGroupWarehouseImportInterface | null> {
  const failed =
    await context.models.savedGroupWarehouseImports.failIfDead(importId);
  if (!failed) return null;
  logImportEnded(context, failed, "expired");
  await deleteStagedFile(failed.stagingKey);
  await logIfVersionPublishedUnrecorded(context, failed);
  await cancelUnfinishedQueries(context, failed);
  return failed;
}

async function cancelUnfinishedQueries(
  context: ReqContext,
  failed: SavedGroupWarehouseImportInterface,
): Promise<void> {
  const ids = failed.queries
    .filter((q) => q.status === "running" || q.status === "queued")
    .map((q) => q.query);
  if (!ids.length) return;
  try {
    // Whoever found the dead import may not be able to read its Data Source.
    const systemContext = await getContextForAgendaJobByOrgId(context.org.id);
    // Failed first, so a live runner can't start a new warehouse job meanwhile.
    await markPendingQueriesAsFailed(
      systemContext,
      ids,
      WAREHOUSE_IMPORT_STOPPED_ERROR,
    );
    const [query] = await getQueriesByIds(systemContext, ids, false);
    if (!query) return;
    await cancelExternalJobsForQueries(
      systemContext,
      await getIntegrationFromDatasourceId(systemContext, query.datasource),
      ids,
      { modelId: failed.id },
    );
  } catch (e) {
    // The import has already ended, so this must not fail the caller.
    context.logger.error(
      e,
      "Failed to cancel a dead warehouse import's warehouse query",
    );
  }
}

/**
 * The process that published the version is gone, so it never logged this
 * itself. A failed lookup must not hide the expired import: the next read
 * finds it already failed and would not check again.
 */
async function logIfVersionPublishedUnrecorded(
  context: ReqContext,
  warehouseImport: SavedGroupWarehouseImportInterface,
): Promise<void> {
  if (warehouseImport.uploadVersion !== null) return;
  try {
    // Its staged file is the upload's source, including an upload deleted since.
    const upload = await context.models.savedGroupUploads.getBySourceKey(
      warehouseImport.stagingKey,
    );
    if (!upload) return;
    logUnrecordedImportVersion(context, warehouseImport, upload.version);
  } catch (e) {
    context.logger.error(
      e,
      "Failed to check whether an expired warehouse import had already published a version",
    );
  }
}
