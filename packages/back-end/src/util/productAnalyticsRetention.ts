import { PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS } from "shared/constants";

const DAY_MS = 24 * 3600 * 1000;

// Results produced before this are past retention
export function getProductAnalyticsRetentionCutoff(
  now: Date = new Date(),
): Date {
  return new Date(
    now.getTime() - PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS * DAY_MS,
  );
}
