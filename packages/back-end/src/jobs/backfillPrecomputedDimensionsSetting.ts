import Agenda from "agenda";
import { getCollection } from "back-end/src/util/mongo.util";
import { logger } from "back-end/src/util/logger";

const JOB_NAME = "backfillPrecomputedDimensionsSetting";

// An unset `disablePrecomputedDimensions` used to read as on in the
// Incremental Pipeline, which post-stratified by dimensions with saved values.
// It now reads as off everywhere, so orgs relying on that keep it by storing it.
export async function backfillPrecomputedDimensionsSetting(): Promise<number> {
  const organizations: string[] = await getCollection("datasources").distinct(
    "organization",
    {
      "settings.pipelineSettings.allowWriting": true,
      $or: [
        { "settings.pipelineSettings.mode": "incremental" },
        {
          "settings.pipelineSettings.incrementalOptInExperimentIds.0": {
            $exists: true,
          },
        },
      ],
      "settings.queries.exposure.dimensionMetadata.specifiedSlices.0": {
        $exists: true,
      },
    },
  );
  if (!organizations.length) return 0;

  const res = await getCollection("organizations").updateMany(
    {
      id: { $in: organizations },
      "settings.disablePrecomputedDimensions": { $exists: false },
    },
    { $set: { "settings.disablePrecomputedDimensions": false } },
  );
  return res.modifiedCount;
}

export default async function (agenda: Agenda) {
  agenda.define(JOB_NAME, async () => {
    const updated = await backfillPrecomputedDimensionsSetting();
    logger.info(
      `Stored pre-computed dimensions as on for ${updated} organizations`,
    );
  });

  const job = agenda.create(JOB_NAME, {});
  job.unique({}, { insertOnly: true });
  job.schedule(new Date());
  await job.save();
}
