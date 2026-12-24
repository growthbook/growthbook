import type { Response } from "express";
import type { TraceHealth } from "shared/nativeTraces";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { getContextFromReq } from "back-end/src/services/organizations";
import {
  getDataSourceById,
  updateDataSource,
} from "back-end/src/models/DataSourceModel";
import {
  getTrustedOrgAttributes,
  getBackendFeatureValue,
} from "back-end/src/services/growthbook";
import { getCollection } from "back-end/src/util/mongo.util";
import { traceMappingSchema } from "back-end/src/services/nativeTraceTables";

type Request = AuthRequest<unknown, { id: string }>;
async function load(req: Request) {
  const context = getContextFromReq(req);
  const ds = await getDataSourceById(context, req.params.id);
  if (
    !ds ||
    ds.type !== "growthbook_clickhouse" ||
    !getBackendFeatureValue(
      "trace-ingest",
      false,
      getTrustedOrgAttributes(context.org),
    )
  )
    throw new Error("Trace preview is unavailable for this Data Source.");
  if (!context.permissions.canRunSqlExplorerQueries(ds))
    context.permissions.throwPermissionError();
  return { context, ds };
}

export async function getTraceHealth(req: Request, res: Response) {
  const { context, ds } = await load(req);
  const row = await getCollection<{
    nativeTraceHealth?: TraceHealth;
    nativeTraceSync?: { ai: boolean };
  }>("datasources").findOne(
    { organization: context.org.id, id: ds.id },
    { projection: { nativeTraceHealth: 1, nativeTraceSync: 1 } },
  );
  res.json({
    status: 200,
    health: row?.nativeTraceHealth ?? {},
    spansReady: !!row?.nativeTraceSync,
    callsReady: !!row?.nativeTraceSync?.ai,
  });
}

export async function setTraceMapping(req: Request, res: Response) {
  const { context, ds } = await load(req);
  if (!context.permissions.canUpdateDataSourceSettings(ds))
    context.permissions.throwPermissionError();
  const parsed = traceMappingSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      status: 400,
      message:
        "Enter valid trace attribute names and an instrumentation scope.",
    });
    return;
  }
  await updateDataSource(context, ds, {
    settings: { ...ds.settings, traceMapping: parsed.data },
  });
  res.json({ status: 200 });
}
