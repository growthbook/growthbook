import { HoldoutInterfaceStringDates } from "shared/validators";
import { useForm } from "react-hook-form";
import { Flex, Text } from "@radix-ui/themes";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { useEnvironments } from "@/services/features";
import { useAuth } from "@/services/auth";
import useCanChangeHoldoutServing from "@/hooks/useCanChangeHoldoutServing";
import Callout from "@/ui/Callout";
import EnvironmentSelect from "@/components/Features/FeatureModal/EnvironmentSelect";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import { genEnvironmentSettings } from "./NewHoldoutForm";

const EditEnvironmentsModal = ({
  holdout,
  experiment,
  handleCloseModal,
  mutate,
}: {
  holdout: HoldoutInterfaceStringDates;
  experiment: ExperimentInterfaceStringDates;
  handleCloseModal: () => void;
  mutate: () => void;
}) => {
  const environments = useEnvironments();
  const canChangeHoldoutServing = useCanChangeHoldoutServing(
    experiment,
    holdout,
  );
  const { apiCall } = useAuth();

  const form = useForm<Partial<HoldoutInterfaceStringDates>>({
    defaultValues: {
      environmentSettings:
        holdout.environmentSettings || genEnvironmentSettings({ environments }),
    },
  });

  const onSubmit = validatedSubmit(form, async (rawValue) => {
    await apiCall<{
      holdout: HoldoutInterfaceStringDates;
    }>(`/holdout/${holdout.id}`, {
      method: "PUT",
      body: JSON.stringify({
        environmentSettings: rawValue.environmentSettings,
      }),
    });
    mutate();
  });

  const environmentSettings = form.watch("environmentSettings") || {};

  return (
    <ModalStandard
      open={true}
      trackingEventModalType=""
      header="Edit Included Environments"
      close={handleCloseModal}
      submit={onSubmit}
      size="lg"
    >
      <Flex direction="column" gap="4">
        <Text size="2" style={{ color: "var(--color-text-mid)" }}>
          Review all environment selections before starting a Holdout. Changes
          made while a Holdout is running can render results inconclusive.
        </Text>
        {experiment.status === "running" && (
          <Callout status="warning">
            <Text>
              Proceed with caution. Holdout is running. Adding or removing
              environments could impact results.{" "}
            </Text>
          </Callout>
        )}
        <EnvironmentSelect
          // Not Feature Publish, which Holdout users may lack.
          canEnableEnvironment={(id) =>
            canChangeHoldoutServing({ updatedEnvironments: [id] })
          }
          isEditing={true}
          environmentSettings={environmentSettings}
          environments={environments}
          setValue={(env, on) => {
            // Read live: enabling every environment calls this once per environment.
            const current = form.getValues("environmentSettings") || {};
            form.setValue("environmentSettings", {
              ...current,
              [env.id]: { ...current[env.id], enabled: on },
            });
          }}
        />
      </Flex>
    </ModalStandard>
  );
};

export default EditEnvironmentsModal;
