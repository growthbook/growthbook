import { v4 as uuidv4 } from "uuid";
import {
  calculateProductAnalyticsDateRange,
  resolveSavedPopulation,
} from "shared/enterprise";
import type {
  SavedGroupWarehouseImportInterface,
  SavedGroupWarehouseImportSource,
} from "shared/validators";
import { ReqContext } from "back-end/types/request";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { getFactTable } from "back-end/src/models/FactTableModel";
import { getQueryStatusesByIds } from "back-end/src/models/QueryModel";
import { getSourceIntegrationObject } from "back-end/src/services/datasource";
import SqlIntegration from "back-end/src/integrations/SqlIntegration";
import { SavedGroupWarehouseImportQueryRunner } from "back-end/src/queryRunners/SavedGroupWarehouseImportQueryRunner";
import {
  getRemoteSavedGroup,
  getRemoteSavedGroupForUpload,
  storagePrefix,
} from "back-end/src/services/remoteSavedGroups";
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
  await assertNoImportRunning(context, group.id);

  const savedPopulation = await context.models.populations.getById(
    source.populationId,
  );
  if (!savedPopulation) {
    throw new NotFoundError(`Population ${source.populationId} not found.`);
  }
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
  const integration = getSourceIntegrationObject(context, datasource, true);
  if (!(integration instanceof SqlIntegration)) {
    throw new BadRequestError("Populations only support SQL Data Sources.");
  }

  const factTable = await getFactTable(context, population.source.factTableId);
  if (!factTable) throw new NotFoundError("Fact table not found.");

  // Fixed now, so the import keeps the dates it was requested for.
  const dateRange = calculateProductAnalyticsDateRange(source.dateRange);
  const record = await context.models.savedGroupWarehouseImports.create({
    savedGroupId: group.id,
    createdBy: context.actorId,
    source: {
      ...source,
      dateStart: dateRange.startDate.toISOString(),
      dateEnd: dateRange.endDate.toISOString(),
      populationSnapshot: savedPopulation.steps,
    },
    queries: [],
    runStarted: null,
    status: "running",
    error: null,
    memberCount: null,
    uploadVersion: null,
  });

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
      attributeKey: group.attributeKey ?? "",
      stagingKey: `${storagePrefix(context, group.id)}/staging/${uuidv4()}.csv`,
    });
  } catch (e) {
    // Don't leave the group blocked by an import that never started.
    await context.models.savedGroupWarehouseImports.update(record, {
      status: "error",
      error: e.message,
    });
    throw e;
  }
}

// Longer than the handoff after the query finishes, which takes seconds.
const ABANDONED_AFTER_MS = 60 * 1000;

/**
 * One import at a time per group. An import whose process died stays
 * `running`, so it only blocks while its query is still going, or finished
 * recently enough that the handoff may still be running.
 */
async function assertNoImportRunning(
  context: ReqContext,
  savedGroupId: string,
): Promise<void> {
  const running =
    await context.models.savedGroupWarehouseImports.getRunning(savedGroupId);
  if (!running) return;

  const cutoff = Date.now() - ABANDONED_AFTER_MS;
  const queries = await getQueryStatusesByIds(
    context.org.id,
    running.queries.map((q) => q.query),
  );
  const abandoned = queries.length
    ? queries.every(
        (q) =>
          (q.status === "succeeded" || q.status === "failed") &&
          (q.finishedAt ?? q.heartbeat).getTime() < cutoff,
      )
    : running.dateUpdated.getTime() < cutoff;
  if (!abandoned) {
    throw new ConflictError(
      "This Saved Group already has a warehouse import running. Wait for it to finish.",
    );
  }
  await context.models.savedGroupWarehouseImports.update(running, {
    status: "error",
    error: "The warehouse import was interrupted. Please try again.",
  });
}

/** One of a remote Saved Group's imports, for polling. */
export async function getWarehouseImport(
  context: ReqContext,
  savedGroupId: string,
  importId: string,
): Promise<SavedGroupWarehouseImportInterface> {
  const group = await getRemoteSavedGroup(context, savedGroupId);
  const found =
    await context.models.savedGroupWarehouseImports.getById(importId);
  if (!found || found.savedGroupId !== group.id) {
    throw new NotFoundError("Could not find that warehouse import");
  }
  return found;
}
