import { FC } from "react";
import { useForm } from "react-hook-form";
import {
  DataSourceEvents,
  DataSourceInterfaceWithParams,
} from "shared/types/datasource";
import { Flex } from "@radix-ui/themes";
import Field from "@/components/Forms/Field";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import Heading from "@/ui/Heading";

type DataSourceEditExperimentEventPropertiesProps = {
  dataSource: DataSourceInterfaceWithParams;
  onSave: (experimentProps: DataSourceEvents) => Promise<void>;
  onCancel: () => void;
};

export const DataSourceEditExperimentEventPropertiesModal: FC<
  DataSourceEditExperimentEventPropertiesProps
> = ({ dataSource, onCancel, onSave }) => {
  const form = useForm<DataSourceEvents>({
    defaultValues: {
      experimentEvent: dataSource.settings?.events?.experimentEvent || "",
      experimentIdProperty:
        dataSource.settings?.events?.experimentIdProperty || "",
      variationIdProperty:
        dataSource.settings?.events?.variationIdProperty || "",
      extraUserIdProperty:
        dataSource.settings?.events?.extraUserIdProperty || "",
    },
  });

  const handleSubmit = validatedSubmit(form, async (value) => {
    await onSave(value);

    form.reset({
      experimentEvent: "",
      experimentIdProperty: "",
      variationIdProperty: "",
      extraUserIdProperty: "",
    });
  });

  const saveEnabled = !!(
    form.watch("experimentEvent") &&
    form.watch("experimentIdProperty") &&
    form.watch("variationIdProperty")
  );

  const flush = { marginBottom: 0 };
  return (
    <ModalStandard
      trackingEventModalType=""
      open={true}
      submit={handleSubmit}
      close={onCancel}
      size="md"
      header="Edit Query Settings"
      cta="Save"
      ctaEnabled={saveEnabled}
    >
      <Flex direction="column" gap="4">
        <Heading as="h4" size="sm" mb="0">
          Experiments
        </Heading>
        <Field
          label="View Experiment Event"
          placeholder="$experiment_started"
          {...form.register("experimentEvent")}
          containerStyle={flush}
        />
        <Field
          label="Experiment Id Property"
          placeholder="Experiment name"
          {...form.register("experimentIdProperty")}
          containerStyle={flush}
        />
        <Field
          label="Variation Id Property"
          placeholder="Variant name"
          {...form.register("variationIdProperty")}
          containerStyle={flush}
        />
        <Field
          label="Extra UserId Property (optional)"
          placeholder=""
          {...form.register("extraUserIdProperty")}
          containerStyle={flush}
          helpText={
            <>
              Will be added to the groupBy along with <code>distinct_id</code>.
            </>
          }
        />
      </Flex>
    </ModalStandard>
  );
};
