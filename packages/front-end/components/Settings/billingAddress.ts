import type { StripeAddress, TaxIdType } from "shared/types/subscriptions";

export const CUSTOMER_DATA_PATH = "/subscription/customer-data";
export const BILLING_ADDRESS_STATUS_PATH =
  "/subscription/billing-address-status";

export interface StripeCustomerData {
  name: string;
  email: string;
  address?: StripeAddress;
  taxConfig: {
    type?: TaxIdType;
    value?: string;
  };
}
