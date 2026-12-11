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
// and two Stripe calls, so answers are kept briefly per org. Saving an
// address clears that org's entry on this server; other servers catch up
// when their entry expires.
const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map<
  string,
  { needsBillingAddress: boolean; expires: number }
>();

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

  const { address } = await getCustomerDataFromServer(org.id);
  const needsBillingAddress = !hasUsableBillingAddress(address);
  cache.set(org.id, {
    needsBillingAddress,
    expires: Date.now() + CACHE_TTL_MS,
  });
  return needsBillingAddress;
}

export function clearBillingAddressStatus(orgId: string) {
  cache.delete(orgId);
}
