import {
  canEditOrbInvoiceDetails,
  hasUsableBillingAddress,
} from "shared/enterprise";
import {
  getCustomerDataFromServer,
  getLicense,
  getSubscriptionFromLicense,
} from "back-end/src/enterprise";

// Any member can ask, and each lookup costs license server and Stripe calls
const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map<
  string,
  { needsBillingAddress: boolean; expires: number }
>();
const inFlight = new Map<string, Promise<boolean>>();

// A hung license server call would otherwise block every later check
const LOOKUP_TIMEOUT_MS = 10 * 1000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error("Timed out checking the billing address")),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function orgNeedsBillingAddress(org: {
  id: string;
  licenseKey?: string;
}): Promise<boolean> {
  // Ineligible orgs never reach the license server
  const license = getLicense(org.licenseKey);
  const subscription = license ? getSubscriptionFromLicense(license) : null;
  if (!canEditOrbInvoiceDetails(subscription)) return false;

  const cached = cache.get(org.id);
  if (cached && cached.expires > Date.now()) {
    return cached.needsBillingAddress;
  }

  const pending = inFlight.get(org.id);
  if (pending) return pending;

  const lookup = withTimeout(
    getCustomerDataFromServer(org.id),
    LOOKUP_TIMEOUT_MS,
  ).then(({ address }) => !hasUsableBillingAddress(address));
  inFlight.set(org.id, lookup);
  try {
    const needsBillingAddress = await lookup;
    // A lookup that began before an address was saved has a stale answer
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
