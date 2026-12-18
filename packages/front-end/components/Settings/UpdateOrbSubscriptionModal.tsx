import { useState, useEffect } from "react";
import { useForm } from "react-hook-form";
import { useSWRConfig } from "swr";
import { Box, Flex, Text } from "@radix-ui/themes";
import {
  AddressElement,
  useElements,
  useStripe,
} from "@stripe/react-stripe-js";
import { TaxIdType, StripeAddress } from "shared/types/subscriptions";
import { SubscriptionInfo } from "shared/enterprise";
import { useStripeContext } from "@/hooks/useStripeContext";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { StopSubmit } from "@/ui/Modal/StopSubmit";
import LoadingSpinner from "@/components/LoadingSpinner";
import Field from "@/components/Forms/Field";
import SelectField from "@/components/Forms/SelectField";
import Tooltip from "@/components/Tooltip/Tooltip";
import { GBInfo } from "@/components/Icons";
import { taxIdTypeOptions } from "@/enterprise/components/Billing/CloudProUpgradeModal";
import Callout from "@/ui/Callout";
import Heading from "@/ui/Heading";
import UIText from "@/ui/Text";
import {
  BILLING_ADDRESS_STATUS_PATH,
  CUSTOMER_DATA_PATH,
  StripeCustomerData,
} from "@/components/Settings/billingAddress";

interface Props {
  subscription?: SubscriptionInfo;
  close: () => void;
}

export default function UpdateOrbSubscriptionModal({
  subscription,
  close,
}: Props) {
  const [loading, setLoading] = useState(false);
  const [customerDataError, setCustomerDataError] = useState<string | null>(
    null,
  );
  // Stripe's AddressElement only reads defaultValues when it mounts, so it
  // waits for the saved address to load
  const [customerDataLoaded, setCustomerDataLoaded] = useState(false);
  const { clientSecret } = useStripeContext();
  const { organization, email } = useUser();
  const { apiCall, orgId } = useAuth();
  const { mutate } = useSWRConfig();
  const elements = useElements();
  const stripe = useStripe();

  const form = useForm<{
    address?: StripeAddress;
    name: string;
    email: string;
    taxIdType?: TaxIdType;
    taxIdValue?: string;
  }>({
    defaultValues: {
      name: "",
      email: "",
      taxIdType: undefined,
      taxIdValue: undefined,
      address: undefined,
    },
  });

  // Fetch customer data from Stripe when component mounts
  useEffect(() => {
    const fetchCustomerData = async () => {
      setLoading(true);
      setCustomerDataError(null);

      try {
        if (!subscription) {
          throw new Error("No subscription found");
        }

        if (subscription.billingPlatform !== "orb") {
          throw new Error(
            "Updating subscription details is not available for this subscription type.",
          );
        }

        if (subscription.isVercelIntegration) {
          throw new Error(
            "To update your subscription details, please go to your Vercel Integration Dashboard.",
          );
        }

        const customerData = await apiCall<StripeCustomerData>(
          CUSTOMER_DATA_PATH,
          {
            method: "GET",
          },
        );

        // Update form values with fetched data
        if (customerData) {
          form.setValue("name", customerData.name);
          form.setValue("email", customerData.email);

          if (customerData.address) {
            form.setValue("address", customerData.address);
          }

          if (customerData.taxConfig.type) {
            form.setValue("taxIdType", customerData.taxConfig.type);
          }
          if (customerData.taxConfig.value) {
            form.setValue("taxIdValue", customerData.taxConfig.value);
          }
        }
      } catch (error) {
        console.error("Failed to fetch customer data:", error);
        setCustomerDataError(
          "Failed to load existing customer data. Please contact support@growthbook.com.",
        );
      } finally {
        setLoading(false);
        setCustomerDataLoaded(true);
      }
    };

    fetchCustomerData();
  }, [apiCall, organization.name, email, form, subscription]);

  const handleSubmit = async () => {
    if (!stripe || !elements || !clientSecret) throw new StopSubmit();

    // Validate inputs
    const { error: submitError } = await elements.submit();
    if (submitError) {
      throw new Error(
        submitError.message || "Unable to validate address inputs",
      );
    }

    // A billing address is required: sales tax and VAT are worked out from it
    const addressElement = elements.getElement("address");
    if (!addressElement) {
      throw new Error(
        "The billing address form didn't load. Refresh the page and try again.",
      );
    }
    const { complete, value } = await addressElement.getValue();
    if (!complete || !value) {
      throw new Error("Please enter your full billing address.");
    }
    form.setValue("address", value.address);
    form.setValue("name", value.name);

    // Submit all customer data to our backend to update the subscription
    await apiCall("/subscription/update-customer-data", {
      method: "POST",
      body: JSON.stringify({
        name: form.watch("name"),
        email: form.watch("email"),
        address: form.watch("address"),
        taxConfig: {
          type: form.watch("taxIdType"),
          value: form.watch("taxIdValue"),
        },
      }),
    });

    // Hide the missing billing address banner without refetching: another
    // server may still hold the old answer for a few minutes
    await mutate(
      `${orgId}::${BILLING_ADDRESS_STATUS_PATH}`,
      { needsBillingAddress: false },
      { revalidate: false },
    );
  };

  const flush = { marginBottom: 0 };

  return (
    <ModalStandard
      trackingEventModalType="update-orb-subscription"
      open={true}
      close={close}
      size="lg"
      cta="Update Details"
      header="Update Invoice Details"
      submit={handleSubmit}
      ctaEnabled={!loading}
    >
      {loading ? (
        <LoadingSpinner />
      ) : customerDataError ? (
        <Callout status="error">{customerDataError}</Callout>
      ) : (
        <Flex direction="column" gap="6">
          <Flex direction="column" gap="4">
            <Box>
              <label>Billing Email</label>
              <Text as="p" mb="2">
                Monthly invoices will be sent to this address
              </Text>
              <Field
                type="email"
                required={true}
                {...form.register("email")}
                defaultValue={form.watch("email")}
                containerStyle={flush}
              />
            </Box>
            <Flex gap="4" wrap="wrap">
              <Box flexGrow="1" flexBasis="200px">
                <SelectField
                  label="Tax ID type"
                  placeholder="(optional)"
                  options={taxIdTypeOptions}
                  value={form.watch("taxIdType") || ""}
                  onChange={(value) => {
                    form.setValue("taxIdType", value as TaxIdType);
                  }}
                  isClearable={true}
                  containerStyle={flush}
                />
              </Box>
              <Box flexGrow="1" flexBasis="200px">
                <Field
                  type="text"
                  placeholder="(optional)"
                  {...form.register("taxIdValue")}
                  label={
                    <span>
                      Tax ID{" "}
                      <Tooltip body="Enter your tax id here. E.G. VAT or EIN">
                        <GBInfo />
                      </Tooltip>
                    </span>
                  }
                  containerStyle={flush}
                />
              </Box>
            </Flex>
          </Flex>
          <Flex direction="column" gap="4">
            <Box>
              <Heading as="h4" size="sm" mb="1">
                Billing Address
              </Heading>
              <UIText color="text-low">
                Shown on your invoices and used to calculate any sales tax or
                VAT that applies.
              </UIText>
            </Box>
            {customerDataLoaded && (
              <AddressElement
                options={{
                  mode: "billing",
                  fields: {
                    phone: "never",
                  },
                  display: {
                    name: "organization",
                  },
                  defaultValues: {
                    name: form.watch("name"),
                    address: {
                      line1: form.watch("address")?.line1,
                      line2: form.watch("address")?.line2,
                      city: form.watch("address")?.city,
                      state: form.watch("address")?.state,
                      postal_code: form.watch("address")?.postal_code,
                      country: form.watch("address")?.country || "",
                    },
                  },
                }}
              />
            )}
          </Flex>
        </Flex>
      )}
    </ModalStandard>
  );
}
