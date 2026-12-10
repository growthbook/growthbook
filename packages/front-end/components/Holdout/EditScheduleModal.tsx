import { HoldoutInterfaceStringDates } from "shared/validators";
import { useForm } from "react-hook-form";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { getHoldoutStage } from "shared/util";
import { useAuth } from "@/services/auth";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import Text from "@/ui/Text";
import ScheduleStatusChangeInputs from "./ScheduleStatusChangeInputs";

const EditScheduleModal = ({
  holdout,
  experiment,
  close,
  mutate,
}: {
  holdout: HoldoutInterfaceStringDates;
  experiment: ExperimentInterfaceStringDates;
  close: () => void;
  mutate: () => void;
}) => {
  const { apiCall } = useAuth();
  const holdoutStage = getHoldoutStage(holdout, experiment);

  const form = useForm<
    Pick<HoldoutInterfaceStringDates, "statusUpdateSchedule">
  >({
    defaultValues: {
      statusUpdateSchedule: {
        startAt: holdout.statusUpdateSchedule?.startAt,
        startAnalysisPeriodAt:
          holdout.statusUpdateSchedule?.startAnalysisPeriodAt,
        stopAt: holdout.statusUpdateSchedule?.stopAt,
      },
    },
  });

  const onSubmit = validatedSubmit(form, async (rawValue) => {
    // Convert Date objects to ISO strings for API
    const statusUpdateSchedule = rawValue.statusUpdateSchedule
      ? {
          ...(holdoutStage === "draft" && {
            startAt: rawValue.statusUpdateSchedule.startAt
              ? new Date(rawValue.statusUpdateSchedule.startAt).toISOString()
              : "",
          }),
          ...(holdoutStage !== "analysis-period" &&
            holdoutStage !== "stopped" && {
              startAnalysisPeriodAt: rawValue.statusUpdateSchedule
                .startAnalysisPeriodAt
                ? new Date(
                    rawValue.statusUpdateSchedule.startAnalysisPeriodAt,
                  ).toISOString()
                : "",
            }),
          ...(holdoutStage !== "stopped" && {
            stopAt: rawValue.statusUpdateSchedule.stopAt
              ? new Date(rawValue.statusUpdateSchedule.stopAt).toISOString()
              : "",
          }),
        }
      : undefined;

    await apiCall<{
      holdout: HoldoutInterfaceStringDates;
    }>(`/holdout/${holdout.id}`, {
      method: "PUT",
      body: JSON.stringify({
        statusUpdateSchedule,
      }),
    });
    mutate();
  });

  return (
    <ModalStandard
      open={true}
      ctaEnabled={holdoutStage !== "stopped" && !experiment.archived}
      trackingEventModalType=""
      header="Edit Holdout Schedule"
      close={close}
      submit={onSubmit}
      size="lg"
    >
      <>
        <Text color="text-mid">
          Schedule the Holdout to start, transition to analysis, and end
          analysis.
        </Text>
        <ScheduleStatusChangeInputs
          form={form}
          holdout={holdout}
          experiment={experiment}
        />
      </>
    </ModalStandard>
  );
};

export default EditScheduleModal;
