import { useForm, UseFormReturn } from "react-hook-form";
import {
  ExperimentInterfaceStringDates,
  ExperimentPhaseStringDates,
  ExperimentTargetingData,
} from "shared/types/experiment";
import React, { useState } from "react";
import { changedTargeting } from "shared/experiments";
import {
  getHoldoutSizes,
  getHoldoutSizesError,
  HoldoutSizes,
  validateAndFixCondition,
} from "shared/util";
import { Separator } from "@radix-ui/themes";
import { useIncrementer } from "@/hooks/useIncrementer";
import { useAuth } from "@/services/auth";
import ConditionInput from "@/components//Features/ConditionInput";
import SelectField from "@/components//Forms/SelectField";
import { formatAttributeOptionLabel } from "@/components/Features/AttributeOptionTooltip";
import useHashAttributeOptions from "@/components/Experiment/useHashAttributeOptions";
import SavedGroupTargetingField, {
  validateSavedGroupTargeting,
} from "@/components/Features/SavedGroupTargetingField";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import { experimentFieldChanges } from "@/components/Experiment/TabbedPage/ExperimentEdits";
import track from "@/services/track";
import HoldoutSizeFields from "@/components/Holdout/HoldoutSizeFields";

export interface Props {
  close: () => void;
  experiment: ExperimentInterfaceStringDates;
  mutate: () => void;
}

type HoldoutTargeting = Pick<
  ExperimentTargetingData,
  "condition" | "savedGroups" | "hashAttribute"
> &
  HoldoutSizes;

export default function EditHoldoutTargetingModal({
  close,
  experiment,
  mutate,
}: Props) {
  const { apiCall } = useAuth();
  const [conditionKey, forceConditionRender] = useIncrementer();

  // As the modal opened, so a change saved since conflicts instead of being
  // overwritten.
  const [opened] = useState(experiment);
  const mainPhase: ExperimentPhaseStringDates | undefined = opened.phases[0];

  const defaultValues: HoldoutTargeting = {
    condition: mainPhase?.condition ?? "",
    savedGroups: mainPhase?.savedGroups ?? [],
    ...getHoldoutSizes(mainPhase),
    hashAttribute: opened.hashAttribute || "id",
  };

  const form = useForm<HoldoutTargeting>({
    defaultValues,
  });

  const onSubmit = validatedSubmit(form, async (value) => {
    const sizesError = opened.status === "draft" && getHoldoutSizesError(value);
    if (sizesError) throw new Error(sizesError.message);

    validateSavedGroupTargeting(value.savedGroups);

    validateAndFixCondition(value.condition, (condition) => {
      form.setValue("condition", condition);
      forceConditionRender();
    });

    await apiCall(`/experiment/${experiment.id}/changes`, {
      method: "POST",
      body: JSON.stringify({
        ...experimentFieldChanges(
          opened,
          changedTargeting(value, defaultValues),
        ),
        // A running holdout's targeting changes as it's saved.
        release: { newPhase: false, reseed: false },
      }),
    });
    mutate();
    track("edit-holdout-targeting");
  });

  return (
    <ModalStandard
      trackingEventModalType=""
      open={true}
      close={close}
      header={`Edit Targeting`}
      submit={onSubmit}
      cta="Save"
      size="lg"
    >
      <TargetingForm
        experiment={experiment}
        form={form}
        conditionKey={conditionKey}
      />
    </ModalStandard>
  );
}

function TargetingForm({
  experiment,
  form,
  conditionKey,
}: {
  experiment: ExperimentInterfaceStringDates;
  form: UseFormReturn<HoldoutTargeting>;
  conditionKey: number;
}) {
  const hashAttributeOptions = useHashAttributeOptions(
    experiment.project,
    form.watch("hashAttribute"),
  );

  return (
    <div className="pt-2">
      <div className="mb-4">
        <SelectField
          withRadixThemedPortal
          containerClassName="flex-1"
          label="Assign variation based on attribute"
          options={hashAttributeOptions}
          sort={false}
          value={form.watch("hashAttribute")}
          onChange={(v) => {
            form.setValue("hashAttribute", v);
          }}
          formatOptionLabel={formatAttributeOptionLabel}
          helpText={"The globally unique tracking key for the experiment"}
        />

        <HoldoutSizeFields
          sizes={{
            holdoutSize: form.watch("holdoutSize"),
            measurementSize: form.watch("measurementSize"),
          }}
          onChange={({ holdoutSize, measurementSize }) => {
            form.setValue("holdoutSize", holdoutSize);
            form.setValue("measurementSize", measurementSize);
          }}
          locked={experiment.status !== "draft"}
        />
      </div>

      <SavedGroupTargetingField
        value={form.watch("savedGroups") || []}
        setValue={(v) => form.setValue("savedGroups", v)}
        project={experiment.project || ""}
      />
      <Separator size="4" my="5" />
      <ConditionInput
        defaultValue={form.watch("condition")}
        onChange={(condition) => form.setValue("condition", condition)}
        key={conditionKey}
        project={experiment.project || ""}
      />
    </div>
  );
}
