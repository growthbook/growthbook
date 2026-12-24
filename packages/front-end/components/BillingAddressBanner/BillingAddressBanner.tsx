import { useState } from "react";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import { canEditOrbInvoiceDetails } from "shared/enterprise";
import { Box } from "@radix-ui/themes";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import useApi from "@/hooks/useApi";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useUser } from "@/services/UserContext";
import { isCloud } from "@/services/env";
import { StripeProvider } from "@/enterprise/components/Billing/StripeProvider";
import UpdateOrbSubscriptionModal from "@/components/Settings/UpdateOrbSubscriptionModal";
import { BILLING_ADDRESS_STATUS_PATH } from "@/components/Settings/billingAddress";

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
    <Box className="contents pagecontents container" mb="4">
      <Callout
        status="warning"
        action={
          canManageBilling ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setUpdateInvoiceDetails(true)}
            >
              Update invoice details
            </Button>
          ) : undefined
        }
      >
        {canManageBilling
          ? "Tax rules for software change on January 1, 2027. Add a billing address so we can charge the right sales tax or VAT."
          : "Tax rules for software change on January 1, 2027. Ask someone who manages billing to add a billing address so we can charge the right sales tax or VAT."}
      </Callout>
      {updateInvoiceDetails && (
        <StripeProvider>
          <UpdateOrbSubscriptionModal
            subscription={subscription || undefined}
            close={() => setUpdateInvoiceDetails(false)}
          />
        </StripeProvider>
      )}
    </Box>
  );
}
