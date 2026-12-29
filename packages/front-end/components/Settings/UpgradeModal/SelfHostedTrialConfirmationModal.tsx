import { useForm } from "react-hook-form";
import { Flex } from "@radix-ui/themes";
import Text from "@/ui/Text";
import Field from "@/components/Forms/Field";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { StopSubmit } from "@/ui/Modal/StopSubmit";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import Callout from "@/ui/Callout";
import { useUser } from "@/services/UserContext";

interface Props {
  close: () => void;
  submit: (name?: string, email?: string) => void | Promise<void>;
  plan: "Pro" | "Enterprise";
  error: string;
}

export default function SelfHostedTrialConfirmationModal({
  plan,
  close,
  submit,
  error,
}: Props) {
  const { name, email } = useUser();
  const form = useForm({
    defaultValues: {
      name,
      email,
    },
  });
  const flush = { marginBottom: 0 };
  return (
    <ModalStandard
      trackingEventModalType=""
      open={true}
      close={close}
      size="md"
      header={`14-day ${plan} Trial for Self-Hosted Accounts`}
      cta={`Start 14-day ${plan} Trial`}
      submit={validatedSubmit(form, async (data) => {
        await submit(data.name, data.email);
        // The parent swaps to the verify-email modal, or passes back an error.
        throw new StopSubmit();
      })}
    >
      <Flex direction="column" gap="4">
        {error ? <Callout status="error">{error}</Callout> : null}
        <Text as="div">
          No credit card required. Simply verify your account via email to start
          your free 14-day {plan} plan trial.
        </Text>
        <Field
          required={true}
          label="Name"
          {...form.register("name")}
          containerStyle={flush}
        />
        <Field
          required={true}
          label="Email address"
          {...form.register("email")}
          containerStyle={flush}
        />
      </Flex>
    </ModalStandard>
  );
}
