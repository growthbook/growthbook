import type { QueryInterface } from "shared/types/query";
import type { OrganizationInterface } from "shared/types/organization";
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

// Retention is opt-in per org; null when the org hasn't turned it on.
export function getOrgProductAnalyticsRetentionCutoff(
  org: Pick<OrganizationInterface, "settings">,
  now: Date = new Date(),
): Date | null {
  return org.settings?.productAnalyticsResultRetentionEnabled
    ? getProductAnalyticsRetentionCutoff(now)
    : null;
}

export function isExpiredProductAnalyticsQuery(
  query: Pick<QueryInterface, "queryType" | "createdAt">,
  cutoff: Date,
): boolean {
  return (
    !!query.queryType &&
    (PRODUCT_ANALYTICS_RETENTION_QUERY_TYPES as readonly string[]).includes(
      query.queryType,
    ) &&
    new Date(query.createdAt) < cutoff
  );
}
