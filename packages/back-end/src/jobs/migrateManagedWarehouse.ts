import { Agenda, Job } from "agenda";
import { getManagedWarehouseUnmappedBuiltinIdentifiers } from "shared/util";
import { GrowthbookClickhouseDataSource } from "shared/types/datasource";
import { getCollection } from "back-end/src/util/mongo.util";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";
import { syncManagedWarehouseIdentifiers } from "back-end/src/services/clickhouse";
import { dangerouslyGetGrowthbookDatasourceBypassPermission } from "back-end/src/models/DataSourceModel";
import { logger } from "back-end/src/util/logger";

// Versioned, one-way migrations of existing managed warehouses. Each warehouse
// records the last one applied in `settings.appliedMigrationVersion` and is
// moved up to `settings.desiredMigrationVersion`, which super admins set per
// org or in bulk. A migration can therefore ship dark, be tried on a few orgs,
// then rolled out to the rest. Lowering the desired version stops further
// migrations but does not undo applied ones. New warehouses start on the latest.
// A failed attempt is retried after a growing delay and listed for super admins.

const MIGRATE_JOB = "migrateManagedWarehouse";
const SWEEP_JOB = "sweepManagedWarehouseMigrations";
const SWEEP_INTERVAL = "1 minute";
const BATCH_SIZE = 20;
const MIGRATE_CONCURRENCY = 2;
// A failed attempt waits twice as long as the one before it, up to a day
const RETRY_BASE_MS = 60 * 1000;
const RETRY_MAX_MS = 24 * 60 * 60 * 1000;
const MAX_FAILURES_LISTED = 50;

type MigrateJob = Job<{ organization: string }>;
type JobContext = Awaited<ReturnType<typeof getContextForAgendaJobByOrgId>>;

// The last failed attempt, kept beside `settings` like the recreate state so
// a settings write can't change it. Cleared on success and on a new request.
type MigrationFailure = { attempts: number; error: string; retryAt: Date };
const failures = () =>
  getCollection<{ organization: string; migrationFailure?: MigrationFailure }>(
    "datasources",
  );

// Returns false to leave the version unchanged so a later sweep pass retries.
// On success, returns the settings the migration wrote: the version is only
// recorded while they still hold, because a concurrent full-settings write (an
// attribute sync working from an older snapshot) can revert them.
type Migration = (
  context: JobContext,
  datasource: GrowthbookClickhouseDataSource,
) => Promise<false | Record<string, unknown>>;

async function getWarehouse(orgId: string) {
  const context = await getContextForAgendaJobByOrgId(orgId);
  const datasource =
    await dangerouslyGetGrowthbookDatasourceBypassPermission(context);
  if (
    !datasource ||
    datasource.type !== "growthbook_clickhouse" ||
    !datasource.settings.useJsonColumns
  ) {
    return null;
  }
  return { context, datasource };
}

// v1: identifiers follow the attribute schema. Built-ins no hash attribute maps
// to are kept as legacy identifiers so nothing that references them breaks.
const useSchemaDerivedIdentifiers: Migration = async (context, datasource) => {
  const attributeSchema = context.org.settings?.attributeSchema;
  const unmapped = (schema: typeof attributeSchema) =>
    getManagedWarehouseUnmappedBuiltinIdentifiers(datasource.settings, schema);
  const migratedIdentifiers = [
    ...new Set([
      ...(datasource.settings.migratedIdentifiers ?? []),
      ...unmapped(attributeSchema),
    ]),
  ];

  // One write for the flag and the identifiers it produces: if those can't be
  // saved (say `id` next to a custom `ID`), the warehouse stays as it was.
  await syncManagedWarehouseIdentifiers(context, attributeSchema, datasource, {
    identifiersFromAttributes: true,
    migratedIdentifiers,
  });

  // That write was derived from the snapshot above, so a concurrent attribute
  // or datasource change may have been overwritten. Retry if so.
  const fresh = await getWarehouse(context.org.id);
  if (!fresh) return false;
  const freshSchema = fresh.context.org.settings?.attributeSchema;
  const inputs = (
    schema: typeof attributeSchema,
    settings: GrowthbookClickhouseDataSource["settings"],
  ) =>
    JSON.stringify([
      schema ?? [],
      settings.migratedIdentifiers ?? [],
      settings.migratedColumns ?? [],
    ]);
  if (
    inputs(attributeSchema, { ...datasource.settings, migratedIdentifiers }) ===
    inputs(freshSchema, fresh.datasource.settings)
  ) {
    return { "settings.identifiersFromAttributes": true };
  }

  // A built-in whose hash attribute went away mid-migration was still listed
  // when it did, so the retry keeps it too.
  const late = unmapped(freshSchema).filter(
    (b) => !migratedIdentifiers.includes(b),
  );
  if (late.length) {
    await getCollection("datasources").updateOne(
      { organization: context.org.id, id: datasource.id },
      { $addToSet: { "settings.migratedIdentifiers": { $each: late } } },
    );
  }
  return false;
};

// Index + 1 is the version a migration brings a warehouse to. Append only.
const MIGRATIONS: Migration[] = [useSchemaDerivedIdentifiers];

export const MANAGED_WAREHOUSE_MIGRATION_VERSION = MIGRATIONS.length;

const JSON_WAREHOUSES = {
  type: "growthbook_clickhouse",
  "settings.useJsonColumns": true,
} as const;

// Behind their desired version, capped at what this build can run.
const PENDING_FILTER = {
  ...JSON_WAREHOUSES,
  $expr: {
    $lt: [
      { $ifNull: ["$settings.appliedMigrationVersion", 0] },
      {
        $min: [
          { $ifNull: ["$settings.desiredMigrationVersion", 0] },
          MIGRATIONS.length,
        ],
      },
    ],
  },
};

export async function setManagedWarehouseDesiredMigrationVersion(
  organizations: string[] | "all",
  version: number,
): Promise<number> {
  const res = await getCollection("datasources").updateMany(
    {
      ...JSON_WAREHOUSES,
      ...(organizations === "all"
        ? {}
        : { organization: { $in: organizations } }),
    },
    {
      $set: { "settings.desiredMigrationVersion": version },
      $unset: { migrationFailure: "" },
    },
  );
  return res.matchedCount;
}

// Warehouse counts by applied version, how many are waiting to migrate, and
// which of those failed their last attempt.
export async function getManagedWarehouseMigrationSummary() {
  const datasources = getCollection("datasources");
  const failed = { ...PENDING_FILTER, migrationFailure: { $exists: true } };
  const [applied, pending, failing, failedDocs] = await Promise.all([
    datasources
      .aggregate<{ _id: number; count: number }>([
        { $match: JSON_WAREHOUSES },
        {
          $group: {
            _id: { $ifNull: ["$settings.appliedMigrationVersion", 0] },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ])
      .toArray(),
    datasources.countDocuments(PENDING_FILTER),
    datasources.countDocuments(failed),
    failures()
      .find(failed, { projection: { organization: 1, migrationFailure: 1 } })
      .sort({ "migrationFailure.retryAt": 1 })
      .limit(MAX_FAILURES_LISTED)
      .toArray(),
  ]);
  return {
    latestVersion: MANAGED_WAREHOUSE_MIGRATION_VERSION,
    applied: applied.map((a) => ({ version: a._id, count: a.count })),
    pending,
    failing,
    failures: failedDocs.flatMap(({ organization, migrationFailure }) =>
      migrationFailure ? [{ organization, ...migrationFailure }] : [],
    ),
  };
}

async function recordFailure(organization: string, error: string) {
  const filter = { ...JSON_WAREHOUSES, organization };
  const doc = await failures().findOne(filter, {
    projection: { migrationFailure: 1 },
  });
  const attempts = (doc?.migrationFailure?.attempts ?? 0) + 1;
  await failures().updateOne(filter, {
    $set: {
      migrationFailure: {
        attempts,
        error,
        retryAt: new Date(
          Date.now() +
            Math.min(RETRY_BASE_MS * 2 ** (attempts - 1), RETRY_MAX_MS),
        ),
      },
    },
  });
}

let agenda: Agenda;

/** Applies, in order, each migration the org's warehouse is waiting on. */
export async function migrateManagedWarehouse(orgId: string) {
  try {
    for (;;) {
      const warehouse = await getWarehouse(orgId);
      if (!warehouse) return;
      const { context, datasource } = warehouse;
      const version = datasource.settings.appliedMigrationVersion ?? 0;
      const desired = datasource.settings.desiredMigrationVersion ?? 0;
      if (version >= Math.min(desired, MIGRATIONS.length)) return;

      const result = await MIGRATIONS[version](context, datasource);
      const recorded =
        result &&
        (
          await getCollection("datasources").updateOne(
            { organization: orgId, id: datasource.id, ...result },
            {
              $set: { "settings.appliedMigrationVersion": version + 1 },
              $unset: { migrationFailure: "" },
            },
          )
        ).matchedCount > 0;
      if (!recorded) {
        logger.warn(
          `Managed warehouse migration v${version + 1} did not complete for org ${orgId}; the sweep will retry`,
        );
        await recordFailure(orgId, "Interrupted by a concurrent change");
        return;
      }
      logger.info(
        `Managed warehouse migrated to v${version + 1} for org ${orgId}`,
      );
    }
  } catch (e) {
    // Version stays behind, so a later sweep pass retries this org.
    logger.error(e, `Failed to migrate managed warehouse for org ${orgId}`);
    await recordFailure(orgId, e instanceof Error ? e.message : String(e));
  }
}

const sweepManagedWarehouseMigrations = async () => {
  // Random batch, so a warehouse that keeps failing can't starve the rest
  const due = await getCollection("datasources")
    .aggregate<{ organization: string }>([
      {
        $match: {
          ...PENDING_FILTER,
          "migrationFailure.retryAt": { $not: { $gt: new Date() } },
        },
      },
      { $sample: { size: BATCH_SIZE } },
      { $project: { organization: 1 } },
    ])
    .toArray();
  if (!due.length) return;

  for (const ds of due) {
    const job = agenda.create(MIGRATE_JOB, {
      organization: ds.organization,
    }) as MigrateJob;
    job.unique({ organization: ds.organization });
    job.schedule(new Date());
    await job.save();
  }

  logger.info(`Managed warehouse migration sweep: enqueued ${due.length}`);
};

export default async function (ag: Agenda) {
  agenda = ag;
  agenda.define(
    MIGRATE_JOB,
    async (job: MigrateJob) => {
      const orgId = job.attrs.data?.organization;
      if (orgId) await migrateManagedWarehouse(orgId);
    },
    { concurrency: MIGRATE_CONCURRENCY, lockLimit: MIGRATE_CONCURRENCY },
  );
  agenda.define(SWEEP_JOB, sweepManagedWarehouseMigrations);

  const job = agenda.create(SWEEP_JOB, {});
  job.unique({});
  job.repeatEvery(SWEEP_INTERVAL);
  await job.save();
}
