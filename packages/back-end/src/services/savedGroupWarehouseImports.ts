import {
  calculateProductAnalyticsDateRange,
  resolveSavedPopulation,
} from "shared/enterprise";
import type {
  SavedGroupWarehouseImportInterface,
  SavedGroupWarehouseImportSource,
} from "shared/validators";
import { getPopulationRuleViolations } from "shared/populations";
import { ReqContext } from "back-end/types/request";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { getFactTable } from "back-end/src/models/FactTableModel";
import { getSourceIntegrationObject } from "back-end/src/services/datasource";
import SqlIntegration from "back-end/src/integrations/SqlIntegration";
import { SavedGroupWarehouseImportQueryRunner } from "back-end/src/queryRunners/SavedGroupWarehouseImportQueryRunner";
import {
  getRemoteSavedGroup,
  deleteStagedFile,
  getRemoteSavedGroupForUpload,
  newStagingKey,
} from "back-end/src/services/remoteSavedGroups";
import {
  logImportEnded,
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
 * next upload version, and returns the import. The query runs in an Agenda
 * job, off the API servers. Needs the same access as a CSV upload, plus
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
    (await countLiveImports(context)) >= MAX_RUNNING_WAREHOUSE_IMPORTS_PER_ORG
  ) {
    context.logger.info(
      {
        event: "warehouse_import_ended",
        outcome: "refused",
        organization: context.org.id,
        savedGroupId: group.id,
        datasourceType: datasource.type,
      },
      "Warehouse import refused",
    );
    throw new TooManyRequestsError(
      `Your organization already has ${MAX_RUNNING_WAREHOUSE_IMPORTS_PER_ORG} warehouse imports running. Try again when one finishes.`,
    );
  }

  // Fixed now, so the import keeps the dates it was requested for.
  const dateRange = calculateProductAnalyticsDateRange(source.dateRange);
  const newImport = () =>
    imports.createIfNoneRunning({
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
  // A running import blocks a new one until its heartbeat goes stale.
  let record = await newImport();
  if (!record && (await expireRunningImport(context, group.id))) {
    record = await newImport();
  }
  if (!record) {
    throw new ConflictError(
      "This Saved Group already has a warehouse import running. Try again when it finishes.",
    );
  }

  try {
    await queueWarehouseImport(context.org.id, record.id);
  } catch (e) {
    // Don't leave the group blocked by an import that will never run.
    await failImport(context, record, e.message, datasource.type);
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
  // runStarted is set once a run begins. A job that runs again after its
  // process died leaves that run to expire from its stale heartbeat.
  if (!record || record.status !== "running" || record.runStarted) return;
  // Waited in the queue past its limit, e.g. while no job process ran.
  const expired =
    await systemContext.models.savedGroupWarehouseImports.expireIfStale(
      record.id,
    );
  if (expired) {
    await onImportExpired(systemContext, expired);
    return;
  }

  const context = await getContextForUserIdInOrg(
    systemContext.org,
    record.createdBy,
  );
  if (!context) {
    await failImport(
      systemContext,
      record,
      "The user who started this import is no longer in the organization. Start a new import.",
    );
    return;
  }

  let datasourceType: string | undefined;
  try {
    const { group, population, integration, factTable } =
      await loadImportInputs(
        context,
        record.savedGroupId,
        record.source.populationId,
        record.source.unit,
        record.source.populationSnapshot,
      );
    datasourceType = integration.datasource.type;
    // The heartbeat is from when the import was queued, which may be stale
    // by now. Renewed first so the run isn't expired as soon as it starts.
    if (
      !(await context.models.savedGroupWarehouseImports.touchHeartbeat(
        record.id,
      ))
    ) {
      return;
    }
    // No cache: a cached query's staged file was already handed off and deleted.
    const runner = new SavedGroupWarehouseImportQueryRunner(
      context,
      record,
      integration,
      false,
    );
    await runner.startAnalysis({
      population,
      factTableMap: new Map([[factTable.id, factTable]]),
      dateRange: {
        startDate: new Date(record.source.dateStart),
        endDate: new Date(record.source.dateEnd),
      },
      attributeKey: group.attributeKey,
    });
    await runner.waitForResults();
  } catch (e) {
    // Does nothing when the runner already failed the import.
    await failImport(context, record, e.message, datasourceType);
  }
}

async function failImport(
  context: ReqContext,
  record: SavedGroupWarehouseImportInterface,
  error: string,
  datasourceType?: string,
): Promise<void> {
  const failed =
    await context.models.savedGroupWarehouseImports.updateIfRunning(record.id, {
      status: "error",
      error,
    });
  if (failed) logImportEnded(context, failed, "error", { datasourceType });
  await deleteStagedFile(record.stagingKey);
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
  const resolved = resolveSavedPopulation({
    population: { populationId: savedPopulation.id, unit },
    savedPopulation,
    datasource: savedPopulation.datasource,
  });
  if (!resolved.ok) throw new BadRequestError(resolved.violations.join(" "));
  const population = resolved.population;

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
  if (!(integration instanceof SqlIntegration)) {
    throw new BadRequestError("Populations only support SQL Data Sources.");
  }
  // Athena's runQuery returns only the first page (999 rows), which would
  // import a partial group. Lift this once services/athena.ts pages results.
  if (datasource.type === "athena") {
    throw new BadRequestError(
      "Warehouse imports don't support Athena Data Sources yet.",
    );
  }

  const factTable = await getFactTable(context, population.source.factTableId);
  if (!factTable) throw new NotFoundError("Fact table not found.");
  // A Population can break after it's saved, e.g. when a saved filter it uses
  // is deleted, and the SQL would then drop that filter and widen the group.
  const ruleViolations = getPopulationRuleViolations({
    datasource: datasource.id,
    userIdTypes: [population.unit],
    steps: [population],
    factTables: [factTable],
  });
  if (ruleViolations.length) {
    throw new BadRequestError(ruleViolations.join(" "));
  }

  return {
    group: { ...group, attributeKey },
    savedPopulation,
    population,
    datasource,
    integration,
    factTable,
  };
}

/**
 * The organization's running imports, after failing those whose process
 * died. Nothing else expires an import nobody polls, so without this dead
 * imports would hold the org's slots for good.
 */
export async function countLiveImports(context: ReqContext): Promise<number> {
  const imports = context.models.savedGroupWarehouseImports;
  let live = 0;
  for (const running of await imports.getAllRunning()) {
    const expired = await imports.expireIfStale(running.id);
    if (expired) await onImportExpired(context, expired);
    else live++;
  }
  return live;
}

/**
 * Fails the group's running import if its process died. True when the group
 * no longer has a running import.
 */
async function expireRunningImport(
  context: ReqContext,
  savedGroupId: string,
): Promise<boolean> {
  const imports = context.models.savedGroupWarehouseImports;
  const running = await imports.getRunning(savedGroupId);
  // Finished between the failed insert and now
  if (!running) return true;
  const expired = await imports.expireIfStale(running.id);
  if (expired) await onImportExpired(context, expired);
  return expired !== null;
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
  const expired = await context.models.savedGroupWarehouseImports.expireIfStale(
    found.id,
  );
  if (expired) await onImportExpired(context, expired);
  return expired ?? found;
}

async function onImportExpired(
  context: ReqContext,
  expired: SavedGroupWarehouseImportInterface,
): Promise<void> {
  logImportEnded(context, expired, "expired");
  await deleteStagedFile(expired.stagingKey);
  await logIfVersionPublishedUnrecorded(context, expired);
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
