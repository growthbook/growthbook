import { useState, useEffect } from "react";
import { useForm } from "react-hook-form";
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
import Checkbox from "@/ui/Checkbox";
import Callout from "@/ui/Callout";

interface StripeCustomerData {
  name: string;
  email: string;
  address?: StripeAddress;
  taxConfig: {
    type?: TaxIdType;
    value?: string;
  };
}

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
  const [showAddress, setShowAddress] = useState(false);
  const [hasExistingAddress, setHasExistingAddress] = useState(false);
  const { clientSecret } = useStripeContext();
  const { organization, email } = useUser();
  const { apiCall } = useAuth();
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
          `/subscription/customer-data`,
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
            setShowAddress(true);
            setHasExistingAddress(true);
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

    if (showAddress) {
      const addressElement = elements.getElement("address");

      if (!addressElement) {
        throw new Error("Unable to get address element");
      }

      const { complete, value } = await addressElement.getValue();

      if (complete && value) {
        form.setValue("address", value.address);
        form.setValue("name", value.name);
      }
    }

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
            {!hasExistingAddress ? (
              <Checkbox
                label="Customize Invoice"
                value={showAddress}
                setValue={setShowAddress}
                description="Add a full billing address and optionally customize the name displayed on invoices."
              />
            ) : null}
            {showAddress && (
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
