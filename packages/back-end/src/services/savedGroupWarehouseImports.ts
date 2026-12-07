import {
  calculateProductAnalyticsDateRange,
  resolveSavedPopulation,
} from "shared/enterprise";
import type {
  SavedGroupWarehouseImportInterface,
  SavedGroupWarehouseImportSource,
} from "shared/validators";
import { getPopulationRuleViolations } from "shared/populations";
import { getUserIdTypesForAttribute } from "shared/util";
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
  assertWarehouseImportSlotFree,
  logUnrecordedImportVersion,
} from "back-end/src/services/savedGroupWarehouseImports.util";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
} from "back-end/src/util/errors";

/**
 * Starts importing a Population's members into a remote Saved Group as its
 * next upload version, and returns the import while its query runs. Needs the
 * same access as a CSV upload, plus permission to query the Population's Data
 * Source.
 */
export async function startWarehouseImport(
  context: ReqContext,
  savedGroupId: string,
  source: SavedGroupWarehouseImportSource,
): Promise<SavedGroupWarehouseImportInterface> {
  const group = await getRemoteSavedGroupForUpload(context, savedGroupId);
  // The CSV header; an empty one would import ids under no attribute
  if (!group.attributeKey) {
    throw new BadRequestError("Remote Saved Groups must have an attributeKey");
  }

  const savedPopulation = await getImportPopulation(
    context,
    source.populationId,
  );
  const resolved = resolveSavedPopulation({
    population: { populationId: savedPopulation.id, unit: source.unit },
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
  // The unit's IDs are matched against the group's attribute, so they must
  // hold the same values; the admin's link is the only way to know. Checked
  // after query permission so the error doesn't reveal the Data Source's links.
  if (
    !getUserIdTypesForAttribute(
      datasource.settings?.userIdTypes ?? [],
      group.attributeKey,
    ).includes(source.unit)
  ) {
    throw new BadRequestError(
      `The identifier type "${source.unit}" isn't linked to the "${group.attributeKey}" attribute on this Data Source. Link them in the Data Source's identifier types.`,
    );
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

  // Fails fast here; the runner checks again when the query actually starts.
  assertWarehouseImportSlotFree();

  // Fixed now, so the import keeps the dates it was requested for.
  const dateRange = calculateProductAnalyticsDateRange(source.dateRange);
  const imports = context.models.savedGroupWarehouseImports;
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

  // No cache: a cached query's staged file was already handed off and deleted.
  const runner = new SavedGroupWarehouseImportQueryRunner(
    context,
    record,
    integration,
    false,
  );
  try {
    return await runner.startAnalysis({
      population,
      factTableMap: new Map([[factTable.id, factTable]]),
      dateRange,
      attributeKey: group.attributeKey,
    });
  } catch (e) {
    // Don't leave the group blocked by an import that never started.
    await imports.updateIfRunning(record.id, {
      status: "error",
      error: e.message,
    });
    await deleteStagedFile(record.stagingKey);
    throw e;
  }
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
