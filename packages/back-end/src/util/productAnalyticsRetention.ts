import type { QueryInterface } from "shared/types/query";
import {
  PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS,
  PRODUCT_ANALYTICS_RETENTION_QUERY_TYPES,
} from "shared/constants";

const DAY_MS = 24 * 3600 * 1000;

// Rows produced before this are past retention. Reads hide them even before
// the retention job has deleted them.
export function getProductAnalyticsRetentionCutoff(
  now: Date = new Date(),
): Date {
  return new Date(
    now.getTime() - PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS * DAY_MS,
  );
}

export function isExpiredProductAnalyticsQuery(
  query: Pick<QueryInterface, "queryType" | "createdAt">,
  cutoff: Date = getProductAnalyticsRetentionCutoff(),
): boolean {
  return (
    !!query.queryType &&
    (PRODUCT_ANALYTICS_RETENTION_QUERY_TYPES as readonly string[]).includes(
      query.queryType,
    ) &&
    new Date(query.createdAt) < cutoff
  );
}
