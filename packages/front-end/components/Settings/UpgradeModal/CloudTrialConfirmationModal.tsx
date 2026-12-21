import { Flex } from "@radix-ui/themes";
import Text from "@/ui/Text";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { StopSubmit } from "@/ui/Modal/StopSubmit";
import Callout from "@/ui/Callout";

interface Props {
  close: () => void;
  submit: () => void | Promise<void>;
  plan: "Pro" | "Enterprise";
  error: string;
}

export default function CloudTrialConfirmationModal({
  plan,
  close,
  submit,
  error,
}: Props) {
  return (
    <ModalStandard
      trackingEventModalType=""
      open={true}
      close={close}
      size="md"
      header={`Start your free 14-day ${plan} Trial`}
      cta="Start Trial"
      submit={async () => {
        await submit();
        // The parent swaps to the success modal, or passes back an error.
        throw new StopSubmit();
      }}
    >
      <Flex direction="column" gap="4">
        {error ? <Callout status="error">{error}</Callout> : null}
        <Text as="div">
          Gain access to {plan} features immediately — no credit card required.
          After 14 days, your account will automatically downgrade to our
          Starter version unless you{" "}
          {plan === "Enterprise"
            ? "contact sales@growthbook.io"
            : "pay to upgrade"}
          .
        </Text>
      </Flex>
    </ModalStandard>
  );
}
