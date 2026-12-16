import Agenda, { Job } from "agenda";
import { AnyBulkWriteOperation, ObjectId } from "mongodb";
import { ColumnInterface, FactTableInterface } from "shared/types/fact-table";
import {
  getAllFactTablesForColumnRefresh,
  getFactTable,
  updateColumnsTopValues,
  updateFactTableColumns,
} from "back-end/src/models/FactTableModel";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";
import { deriveUserIdTypesFromColumns } from "back-end/src/util/factTable";
import { FACT_TABLE_COLUMNS_REFRESH_FREQUENCY_HOURS } from "back-end/src/util/secrets";
import { logger } from "back-end/src/util/logger";
import {
  refreshColumnTopValues,
  runColumnDetectionQuery,
} from "back-end/src/services/factTableColumns";

const JOB_NAME = "refreshFactTableColumns";
const QUEUE_JOB_NAME = "queueScheduledFactTableColumnsRefreshes";

type RefreshFactTableColumnsJob = Job<{
  organization: string;
  factTableId: string;
  // Queued by the weekly sweep; any other queue overwrites the data, clearing it
  scheduled?: boolean;
}>;

const refreshFactTableColumns = async (
  job: RefreshFactTableColumnsJob,
  refreshHours: number,
) => {
  const { organization, factTableId, scheduled } = job.attrs.data;

  if (!factTableId || !organization) return;

  const context = await getContextForAgendaJobByOrgId(organization);

  const factTable = await getFactTable(context, factTableId);
  if (!factTable) return;
  // The sweep may have queued a table that was archived since. A refresh a
  // user asked for still runs, so it clears columnRefreshPending.
  if (factTable.archived && scheduled) return;

  const datasource = await getDataSourceById(context, factTable.datasource);
  if (!datasource) {
    await updateFactTableColumns(
      factTable,
      { columnRefreshPending: false, columnsError: "Datasource not found" },
      context,
    );
    return;
  }

  const columnDetectionChanges: Partial<
    Pick<
      FactTableInterface,
      "columns" | "columnsError" | "columnRefreshPending" | "userIdTypes"
    >
  > = {};
  let detectedColumns: ColumnInterface[] | null = null;

  try {
    // The query can be slow, so the detected types go onto the columns as
    // they are now, not as loaded: edits and Auto Slice refills made while it
    // ran survive
    detectedColumns = await runColumnDetectionQuery(
      context,
      datasource,
      factTable,
      async () =>
        (await getFactTable(context, factTableId))?.columns ??
        factTable.columns,
    );
    columnDetectionChanges.columns = detectedColumns;
    columnDetectionChanges.columnsError = null;
    columnDetectionChanges.userIdTypes = deriveUserIdTypesFromColumns(
      datasource,
      detectedColumns,
      factTable.userIdColumns,
    );
  } catch (e) {
    columnDetectionChanges.columnsError = e.message;
  }

  // Column types are now known (or detection failed). Clear pending status before the slow top-values
  // scan so metric creation unblocks as soon as types are available.
  columnDetectionChanges.columnRefreshPending = false;
  await updateFactTableColumns(factTable, columnDetectionChanges, context);

  // Top values can take minutes on large tables. Run
  // and persist them after column detection is complete.
  if (detectedColumns) {
    await updateColumnsTopValues({
      context,
      factTable,
      updates: await refreshColumnTopValues(
        context,
        datasource,
        factTable,
        detectedColumns,
      ),
    });
  }

  // agenda saves the job as held here once this returns, so copy in a refresh
  // queued during the run, or keep a swept table's slot for the next period
  const queued = await agenda._collection.findOne(
    { _id: job.attrs._id },
    { projection: { nextRunAt: 1, data: 1 } },
  );
  if (queued?.nextRunAt) {
    job.attrs.nextRunAt = queued.nextRunAt;
    job.attrs.data = queued.data;
  } else if (scheduled && job.attrs.lastRunAt) {
    job.attrs.nextRunAt = new Date(
      job.attrs.lastRunAt.getTime() + refreshHours * 60 * 60 * 1000,
    );
  }
};

// Queues a refresh of every fact table, spread over the period so the
// warehouses aren't all queried at once. Pending refreshes are read once and
// each write hits the job's index, so the sweep stays linear in the number of
// fact tables.
export async function queueScheduledFactTableColumnsRefreshes(
  refreshHours = FACT_TABLE_COLUMNS_REFRESH_FREQUENCY_HOURS,
) {
  const now = Date.now();
  const factTables = await getAllFactTablesForColumnRefresh();
  const periodMs = refreshHours * 60 * 60 * 1000;
  const pending = new Map(
    (
      await agenda._collection
        .find({ name: JOB_NAME }, { projection: PENDING_PROJECTION })
        .toArray()
    ).map((j) => [`${j.organization}/${j.factTableId}`, j as PendingRefresh]),
  );
  const ops = factTables.flatMap((factTable, i) => {
    const runAt = new Date(now + (periodMs * i) / factTables.length);
    return refreshAtWrite(
      factTable,
      runAt,
      pending.get(`${factTable.organization}/${factTable.id}`) ?? null,
    );
  });
  if (ops.length) {
    await agenda._collection.bulkWrite(ops, { ordered: false });
  }
}

let agenda: Agenda;
export default async function (
  ag: Agenda,
  refreshHours = FACT_TABLE_COLUMNS_REFRESH_FREQUENCY_HOURS,
) {
  agenda = ag;

  // The sweep's upserts and agenda's unique saves look jobs up by these
  agenda._collection
    .createIndex({ name: 1, organization: 1, factTableId: 1 })
    .catch((e) => {
      logger.error(e, "Error creating index for refreshFactTableColumns");
    });

  agenda.define(JOB_NAME, (job: RefreshFactTableColumnsJob) =>
    refreshFactTableColumns(job, refreshHours),
  );
  // A sweep over many fact tables can outlast the default 10-minute lock
  agenda.define(QUEUE_JOB_NAME, { lockLifetime: 60 * 60 * 1000 }, () =>
    queueScheduledFactTableColumnsRefreshes(refreshHours),
  );

  // Restarts keep the sweep's next run; a changed interval replaces the sweep
  const repeatInterval = `${refreshHours} hours`;
  await agenda.cancel({
    name: QUEUE_JOB_NAME,
    repeatInterval: { $ne: repeatInterval },
  });
  const queueJob = agenda.create(QUEUE_JOB_NAME, {});
  queueJob.unique({ repeatInterval }, { insertOnly: true });
  queueJob.repeatEvery(repeatInterval);
  await queueJob.save();
  // Instances starting at once can each insert a sweep; keep the oldest
  const [, ...extra] = await agenda._collection
    .find({ name: QUEUE_JOB_NAME }, { projection: { _id: 1 } })
    .sort({ _id: 1 })
    .toArray();
  if (extra.length) {
    await agenda._collection.deleteMany({
      _id: { $in: extra.map((j) => j._id) },
    });
  }
}

function createRefreshJob(
  factTable: Pick<FactTableInterface, "id" | "organization">,
  runAt: Date,
  scheduled = false,
) {
  const job = agenda.create(JOB_NAME, {
    organization: factTable.organization,
    factTableId: factTable.id,
    ...(scheduled && { scheduled }),
  }) as RefreshFactTableColumnsJob;
  job.unique({
    organization: factTable.organization,
    factTableId: factTable.id,
  });
  return job.schedule(runAt);
}

export async function queueFactTableColumnsRefresh(
  factTable: Pick<FactTableInterface, "id" | "organization">,
) {
  await createRefreshJob(factTable, new Date()).save();
}

// The unique upserts store organization and factTableId at the top level
const PENDING_PROJECTION = { organization: 1, factTableId: 1, nextRunAt: 1 };
type PendingRefresh = { _id: ObjectId; nextRunAt?: Date | null };

// The writes that schedule a refresh for runAt, given the table's refresh job
// as read. None when a refresh is pending, whenever it's due: a later one is
// an event forwarder sync waiting for the warehouse. The update re-checks
// that, so one queued after the read is kept.
function refreshAtWrite(
  factTable: Pick<FactTableInterface, "id" | "organization">,
  runAt: Date,
  pending: PendingRefresh | null,
): AnyBulkWriteOperation[] {
  if (pending?.nextRunAt) return [];
  // What agenda's unique save inserts; an insert only, so it never moves a
  // refresh queued after the read. It also recreates a job that old job
  // cleanup deleted after the read, which the update then misses.
  const props = createRefreshJob(factTable, runAt, true).toJSON();
  const unique = props.unique;
  delete props._id;
  delete props.unique;
  delete props.uniqueOpts;
  const insert: AnyBulkWriteOperation = {
    updateOne: {
      filter: { name: JOB_NAME, ...unique },
      update: { $setOnInsert: { ...props, lastModifiedBy: agenda._name } },
      upsert: true,
    },
  };
  if (!pending) return [insert];
  // A refresh that already ran becomes the sweep's. One running now is this
  // cycle's refresh: agenda saves it when it finishes, which would wipe a
  // schedule written meanwhile.
  return [
    {
      updateOne: {
        filter: { _id: pending._id, nextRunAt: null, lockedAt: null },
        update: {
          $set: {
            nextRunAt: runAt,
            lastModifiedBy: agenda._name,
            "data.scheduled": true,
          },
        },
      },
    },
    insert,
  ];
}

/**
 * Same job as queueFactTableColumnsRefresh, but scheduled for a future runAt.
 * Moves a pending refresh to runAt even when later, so repeated calls debounce.
 */
export async function queueFactTableColumnsRefreshAt(
  factTable: Pick<FactTableInterface, "id" | "organization">,
  runAt: Date,
) {
  await createRefreshJob(factTable, runAt).save();
}
