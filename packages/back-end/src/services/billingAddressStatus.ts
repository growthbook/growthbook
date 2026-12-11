import {
  canEditOrbInvoiceDetails,
  hasUsableBillingAddress,
} from "shared/enterprise";
import {
  getCustomerDataFromServer,
  getLicense,
  getSubscriptionFromLicense,
} from "back-end/src/enterprise";

// Any member can ask, and each uncached answer costs a license server call
// and two Stripe calls, so answers are kept briefly per org and concurrent
// requests share one lookup. Saving an address clears that org's entry on
// this server; other servers catch up when their entry expires.
const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map<
  string,
  { needsBillingAddress: boolean; expires: number }
>();
const inFlight = new Map<string, Promise<boolean>>();

export async function orgNeedsBillingAddress(org: {
  id: string;
  licenseKey?: string;
}): Promise<boolean> {
  // Only orgs that can add one in "Update Invoice Details" are asked to,
  // and the rest never reach the license server
  const license = getLicense(org.licenseKey);
  const subscription = license ? getSubscriptionFromLicense(license) : null;
  if (!canEditOrbInvoiceDetails(subscription)) return false;

  const cached = cache.get(org.id);
  if (cached && cached.expires > Date.now()) {
    return cached.needsBillingAddress;
  }

  const pending = inFlight.get(org.id);
  if (pending) return pending;

  const lookup = getCustomerDataFromServer(org.id).then(
    ({ address }) => !hasUsableBillingAddress(address),
  );
  inFlight.set(org.id, lookup);
  try {
    const needsBillingAddress = await lookup;
    // A lookup that started before an address was saved read the old
    // customer, so its answer must not be cached
    if (inFlight.get(org.id) === lookup) {
      cache.set(org.id, {
        needsBillingAddress,
        expires: Date.now() + CACHE_TTL_MS,
      });
    }
    return needsBillingAddress;
  } finally {
    if (inFlight.get(org.id) === lookup) inFlight.delete(org.id);
  }
}

export function clearBillingAddressStatus(orgId: string) {
  cache.delete(orgId);
  inFlight.delete(orgId);
}
