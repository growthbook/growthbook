import { useState } from "react";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import { canEditOrbInvoiceDetails } from "shared/enterprise";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import useApi from "@/hooks/useApi";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useUser } from "@/services/UserContext";
import { isCloud } from "@/services/env";
import { StripeProvider } from "@/enterprise/components/Billing/StripeProvider";
import UpdateOrbSubscriptionModal from "@/components/Settings/UpdateOrbSubscriptionModal";
import { BILLING_ADDRESS_STATUS_PATH } from "@/components/Settings/billingAddress";

// Asks orgs on Orb subscriptions to add the billing address that sales tax
// and VAT are worked out from. Billing admins can add it from here; other
// members are asked to contact an admin. Disappears once one is saved.
export function BillingAddressBannerContainer() {
  const enabled = useFeatureIsOn("billing-address-banner");
  const { subscription } = useUser();
  const permissionsUtil = usePermissionsUtil();
  const canManageBilling = permissionsUtil.canManageBilling();
  const [updateInvoiceDetails, setUpdateInvoiceDetails] = useState(false);

  const eligible =
    enabled && isCloud() && canEditOrbInvoiceDetails(subscription);

  const { data } = useApi<{ needsBillingAddress: boolean }>(
    BILLING_ADDRESS_STATUS_PATH,
    {
      shouldRun: () => eligible,
      autoRevalidate: false,
      shouldRetryOnError: false,
    },
  );

  if (!eligible || !data?.needsBillingAddress) {
    return null;
  }

  return (
    <div className="contents pagecontents container mb-3">
      <Callout
        status="warning"
        action={
          canManageBilling ? (
            <Button size="sm" onClick={() => setUpdateInvoiceDetails(true)}>
              Update invoice details
            </Button>
          ) : undefined
        }
      >
        {canManageBilling
          ? "Add a billing address by January 1, 2027. We need it to calculate sales tax and VAT."
          : "Your organization needs a billing address by January 1, 2027 to calculate sales tax and VAT. Ask an admin to add one."}
      </Callout>
      {updateInvoiceDetails && (
        <StripeProvider>
          <UpdateOrbSubscriptionModal
            subscription={subscription || undefined}
            close={() => setUpdateInvoiceDetails(false)}
          />
        </StripeProvider>
      )}
    </div>
  );
}
