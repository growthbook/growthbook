import type { SubscriptionInfo } from "../../src/enterprise/license-consts";
import {
  canEditOrbInvoiceDetails,
  hasUsableBillingAddress,
} from "../../src/enterprise/billing-address";

function sub(overrides: Partial<SubscriptionInfo> = {}): SubscriptionInfo {
  return {
    externalId: "sub_123",
    trialEnd: null,
    status: "active",
    hasPaymentMethod: true,
    nextBillDate: "Thu Oct 01 2026",
    dateToBeCanceled: "",
    cancelationDate: "",
    pendingCancelation: false,
    isVercelIntegration: false,
    billingPlatform: "orb",
    stripeCustomerId: "cus_123",
    ...overrides,
  };
}

describe("hasUsableBillingAddress", () => {
  it("needs a country", () => {
    expect(hasUsableBillingAddress(undefined)).toBe(false);
    expect(hasUsableBillingAddress(null)).toBe(false);
    expect(
      hasUsableBillingAddress({ country: " ", postal_code: "94103" }),
    ).toBe(false);
  });

  it("needs a postal code in the US and Canada", () => {
    expect(hasUsableBillingAddress({ country: "US", postal_code: null })).toBe(
      false,
    );
    expect(hasUsableBillingAddress({ country: "ca", postal_code: "" })).toBe(
      false,
    );
    expect(
      hasUsableBillingAddress({ country: "US", postal_code: "94103" }),
    ).toBe(true);
  });

  it("accepts a country alone elsewhere", () => {
    expect(hasUsableBillingAddress({ country: "DE", postal_code: null })).toBe(
      true,
    );
  });
});

describe("canEditOrbInvoiceDetails", () => {
  it("allows current Orb subscriptions", () => {
    expect(canEditOrbInvoiceDetails(sub())).toBe(true);
    expect(canEditOrbInvoiceDetails(sub({ status: "past_due" }))).toBe(true);
  });

  it("excludes subscriptions edited elsewhere or not billing", () => {
    expect(canEditOrbInvoiceDetails(null)).toBe(false);
    expect(canEditOrbInvoiceDetails(sub({ billingPlatform: "stripe" }))).toBe(
      false,
    );
    expect(canEditOrbInvoiceDetails(sub({ isVercelIntegration: true }))).toBe(
      false,
    );
    expect(canEditOrbInvoiceDetails(sub({ status: "canceled" }))).toBe(false);
    expect(canEditOrbInvoiceDetails(sub({ status: "trialing" }))).toBe(false);
    expect(canEditOrbInvoiceDetails(sub({ stripeCustomerId: undefined }))).toBe(
      false,
    );
  });
});
