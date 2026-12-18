import type { SubscriptionInfo } from "./license-consts";

// Sales tax and VAT are worked out from a customer's billing address: the
// country, plus the postal code in the US and Canada. The license server
// applies the same rule to new subscriptions.
const POSTAL_CODE_REQUIRED_COUNTRIES = new Set(["US", "CA"]);

export function hasUsableBillingAddress(
  address:
    | { country?: string | null; postal_code?: string | null }
    | null
    | undefined,
): boolean {
  const country = (address?.country ?? "").trim().toUpperCase();
  if (!country) return false;
  if (POSTAL_CODE_REQUIRED_COUNTRIES.has(country)) {
    return !!(address?.postal_code ?? "").trim();
  }
  return true;
}

// Orgs that keep their billing address in "Update Invoice Details": a current
// Orb subscription that isn't billed through Vercel.
export function canEditOrbInvoiceDetails(
  subscription: SubscriptionInfo | null | undefined,
): boolean {
  return (
    subscription?.billingPlatform === "orb" &&
    (subscription.status === "active" || subscription.status === "past_due") &&
    !subscription.isVercelIntegration &&
    !!subscription.stripeCustomerId
  );
}
