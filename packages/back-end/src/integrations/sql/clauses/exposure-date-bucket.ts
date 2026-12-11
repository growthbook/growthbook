import { SqlDialect } from "shared/types/sql";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function getBucketLabel(bucketStartMs: number): string {
  return `${new Date(bucketStartMs).toISOString().substring(0, 19)}Z`;
}

// Buckets get finer the younger the experiment is.
export function getExposureDateBucket(
  dialect: SqlDialect,
  startDate: Date,
  endDate: Date,
): string {
  const startMs = startDate.getTime();
  const endMs = endDate.getTime();
  const elapsedMs = endMs - startMs;

  if (elapsedMs > DAY) {
    return dialect.formatDate(
      dialect.dateTrunc("first_exposure_timestamp", "day"),
    );
  }
  if (elapsedMs > HOUR) {
    return dialect.formatDateTimeString(
      dialect.dateTrunc("first_exposure_timestamp", "hour"),
    );
  }

  // Warehouses can't all truncate to these bucket sizes, so the bucket
  // boundaries are computed here instead.
  const bucketMs =
    elapsedMs <= 10 * MINUTE
      ? 30 * SECOND
      : elapsedMs <= 30 * MINUTE
        ? MINUTE
        : 5 * MINUTE;

  const whens: string[] = [];
  let bucketStartMs = Math.floor(startMs / bucketMs) * bucketMs;
  for (; bucketStartMs + bucketMs < endMs; bucketStartMs += bucketMs) {
    whens.push(
      `WHEN first_exposure_timestamp < ${dialect.toTimestamp(
        new Date(bucketStartMs + bucketMs),
      )} THEN '${getBucketLabel(bucketStartMs)}'`,
    );
  }

  // The cast gives the label a type when it is the only bucket, which some
  // warehouses need to group on it.
  const lastBucket = dialect.castToString(`'${getBucketLabel(bucketStartMs)}'`);
  if (!whens.length) return lastBucket;

  return `CASE
    ${whens.join("\n")}
    ELSE ${lastBucket}
  END`;
}
