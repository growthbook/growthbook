import { postgresDialect } from "shared/dialects";
import { getExposureDateBucket } from "back-end/src/integrations/sql/clauses/exposure-date-bucket";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const start = new Date("2026-01-01T15:00:10Z");
const bucket = (elapsedMs: number, startDate = start) =>
  getExposureDateBucket(
    postgresDialect,
    startDate,
    new Date(startDate.getTime() + elapsedMs),
  );
const labels = (sql: string) =>
  [...sql.matchAll(/'(\d{4}-\d{2}-\d{2}T[\d:]+Z)'/g)].map((m) => m[1]);

const dayBucket =
  "to_char(date_trunc('day', first_exposure_timestamp), 'YYYY-MM-DD')";

describe("getExposureDateBucket", () => {
  it("buckets by 30 seconds in the first 10 minutes", () => {
    const sql = bucket(10 * MINUTE);
    expect(labels(sql).slice(0, 3)).toEqual([
      "2026-01-01T15:00:00Z",
      "2026-01-01T15:00:30Z",
      "2026-01-01T15:01:00Z",
    ]);
    expect(labels(sql)).toHaveLength(21);
    expect(sql).toContain(
      "WHEN first_exposure_timestamp < '2026-01-01 15:00:30' THEN '2026-01-01T15:00:00Z'",
    );
    expect(sql).toContain("ELSE cast('2026-01-01T15:10:00Z' as varchar)");
    expect(sql).not.toContain(dayBucket);
  });

  it("buckets by the minute in the first 30 minutes", () => {
    expect(labels(bucket(10 * MINUTE + 1)).slice(0, 2)).toEqual([
      "2026-01-01T15:00:00Z",
      "2026-01-01T15:01:00Z",
    ]);
    expect(labels(bucket(30 * MINUTE))).toHaveLength(31);
  });

  it("buckets by 5 minutes in the first hour", () => {
    expect(labels(bucket(30 * MINUTE + 1)).slice(0, 2)).toEqual([
      "2026-01-01T15:00:00Z",
      "2026-01-01T15:05:00Z",
    ]);
    expect(labels(bucket(HOUR))).toHaveLength(13);
  });

  it("truncates to the hour in the first day", () => {
    const hourBucket =
      "to_char(date_trunc('hour', first_exposure_timestamp), 'YYYY-MM-DD HH24:MI:SS.MS')";
    expect(bucket(HOUR + 1)).toBe(hourBucket);
    expect(bucket(24 * HOUR)).toBe(hourBucket);
  });

  it("truncates to the day after the first day", () => {
    expect(bucket(24 * HOUR + 1)).toBe(dayBucket);
  });

  it("returns a single bucket without a CASE", () => {
    expect(bucket(5 * 1000)).toBe("cast('2026-01-01T15:00:00Z' as varchar)");
  });
});
