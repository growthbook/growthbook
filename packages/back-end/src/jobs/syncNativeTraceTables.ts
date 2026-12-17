import Agenda from "agenda";
import { isManagedWarehouseAwaitingProvisioning } from "shared/util";
import type { TraceHealth } from "shared/nativeTraces";
import { getCollection } from "back-end/src/util/mongo.util";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";
import {
  getBackendFeatureValue,
  getTrustedOrgAttributes,
} from "back-end/src/services/growthbook";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import {
  createFactTable,
  getFactTable,
  dangerouslyGetFactTableByIdBypassPermission,
  dangerouslySyncManagedWarehouseFactTable,
} from "back-end/src/models/FactTableModel";
import { getCreateMetricPropsFromBody } from "back-end/src/api/fact-metrics/postFactMetric";
import {
  modelCallMetrics,
  traceTables,
  traceMappingSchema,
} from "back-end/src/services/nativeTraceTables";
import type { ApiReqContext } from "back-end/types/api";
import { logger } from "back-end/src/util/logger";

const JOB = "syncNativeTraceTables";
const VERSION = 1;
type Pending = {
  id: string;
  organization: string;
  nativeTraceHealth: TraceHealth;
  dateUpdated?: Date;
  nativeTraceSync?: { ai: boolean };
};

async function createMetrics(context: ApiReqContext, projects: string[]) {
  for (const { id, ...body } of modelCallMetrics(projects)) {
    if (
      body.metricType === "quantile" &&
      !context.hasPremiumFeature("quantile-metrics")
    )
      continue;
    if (await context.models.factMetrics.getById(id)) continue;
    const props = await getCreateMetricPropsFromBody(
      body,
      context.org,
      (tableId) => getFactTable(context, tableId),
    );
    await context.models.factMetrics.create({ ...props, id });
  }
}

async function sync(row: Pending) {
  const context = await getContextForAgendaJobByOrgId(row.organization);
  if (
    !getBackendFeatureValue(
      "trace-ingest",
      false,
      getTrustedOrgAttributes(context.org),
    )
  )
    return;
  const ds = await getDataSourceById(context, row.id);
  if (
    !ds ||
    ds.type !== "growthbook_clickhouse" ||
    isManagedWarehouseAwaitingProvisioning(ds) ||
    !ds.settings.tracesProvisioned ||
    (ds.settings.tracesSchemaVersion ?? 0) < 9
  )
    return;
  const ai = !!(row.nativeTraceHealth.aiAt || row.nativeTraceSync?.ai);
  const mapping = traceMappingSchema.parse(ds.settings.traceMapping ?? {});
  for (const desired of traceTables(ds.id, ds.projects ?? [], mapping, ai)) {
    if (!desired.id) throw new Error("Missing managed Fact Table ID");
    const existing = await dangerouslyGetFactTableByIdBypassPermission(
      row.organization,
      desired.id,
    );
    if (!existing) {
      await createFactTable(context, desired);
      continue;
    }
    if (existing.datasource !== ds.id || existing.managedBy !== "api")
      throw new Error(
        "A different Fact Table already uses the managed trace ID",
      );
    await dangerouslySyncManagedWarehouseFactTable(context, existing, {
      sql: desired.sql,
      projects: desired.projects,
      userIdTypes: desired.userIdTypes,
    });
  }
  // Only the first time, so a metric someone deletes stays deleted.
  if (ai && !row.nativeTraceSync?.ai)
    await createMetrics(context, ds.projects ?? []);
  // A concurrent settings change must remain pending for the next sweep.
  await getCollection("datasources").updateOne(
    {
      organization: row.organization,
      id: ds.id,
      dateUpdated: row.dateUpdated ?? null,
    },
    {
      $set: {
        nativeTraceSync: {
          version: VERSION,
          ai,
          updated: row.dateUpdated ?? null,
        },
      },
    },
  );
}

export default async function addTraceTableJob(agenda: Agenda) {
  agenda.define(JOB, { concurrency: 1, lockLimit: 1 }, async () => {
    const pending = getCollection<Pending>("datasources").find(
      {
        type: "growthbook_clickhouse",
        "settings.tracesProvisioned": true,
        "settings.tracesSchemaVersion": { $gte: 9 },
        nativeTraceHealth: { $exists: true },
        $or: [
          { "nativeTraceSync.version": { $ne: VERSION } },
          {
            "nativeTraceHealth.aiAt": { $exists: true },
            "nativeTraceSync.ai": { $ne: true },
          },
          {
            $expr: {
              $ne: [
                { $ifNull: ["$dateUpdated", null] },
                "$nativeTraceSync.updated",
              ],
            },
          },
        ],
      },
      {
        projection: {
          id: 1,
          organization: 1,
          nativeTraceHealth: 1,
          nativeTraceSync: 1,
          dateUpdated: 1,
        },
      },
    );
    for await (const row of pending) {
      try {
        await sync(row);
      } catch (e) {
        logger.error(
          { err: e, organization: row.organization },
          "Failed to sync trace Fact Tables",
        );
      }
    }
  });
  const job = agenda.create(JOB, {});
  job.unique({});
  job.repeatEvery("1 minute");
  await job.save();
}
