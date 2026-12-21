import {
  BuiltInChecklistItemKey,
  ChecklistTask,
  ExperimentLaunchChecklistInterface,
} from "shared/types/experimentLaunchChecklist";
import {
  BUILT_IN_CHECKLIST_ITEM_LABELS,
  builtInChecklistItemKeyValidator,
} from "shared/validators";
import { useEffect, useState } from "react";
import { PiPlusBold } from "react-icons/pi";
import { Box, Flex } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import useApi from "@/hooks/useApi";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Heading from "@/ui/Heading";
import LoadingSpinner from "@/components/LoadingSpinner";
import Button from "@/ui/Button";
import Text from "@/ui/Text";
import HelperText from "@/ui/HelperText";
import Checkbox from "@/ui/Checkbox";
import SortableExperimentChecklist from "./SortableExperimentChecklist";
import NewExperimentChecklistItem from "./NewExperimentChecklistItem";

type ProjectParams = {
  projectId: string;
  projectName: string;
};

export default function ExperimentCheckListModal({
  close,
  projectParams,
}: {
  close: () => void;
  projectParams?: ProjectParams;
}) {
  const [loading, setLoading] = useState(true);
  const { data, mutate } = useApi<{
    checklist: ExperimentLaunchChecklistInterface;
  }>(
    `/experiments/launch-checklist?projectId=${projectParams?.projectId || ""}`,
  );

  const checklist = data?.checklist;

  const { apiCall } = useAuth();
  const [experimentLaunchChecklist, setExperimentLaunchChecklist] = useState<
    ChecklistTask[]
  >([]);
  const [hiddenBuiltInItems, setHiddenBuiltInItems] = useState<
    BuiltInChecklistItemKey[]
  >([]);
  const [newTaskInput, setNewTaskInput] = useState<ChecklistTask | undefined>(
    undefined,
  );

  async function handleSubmit() {
    if (!experimentLaunchChecklist) return;

    const tasks = experimentLaunchChecklist.filter((t) => !!t.task);

    if (checklist?.id) {
      await apiCall(`/experiments/launch-checklist/${checklist.id}`, {
        method: "PUT",
        body: JSON.stringify({ tasks, hiddenBuiltInItems }),
      });
    } else {
      await apiCall(`/experiments/launch-checklist`, {
        method: "POST",
        body: JSON.stringify({
          tasks,
          projectId: projectParams?.projectId,
          hiddenBuiltInItems,
        }),
      });
    }
    mutate();
  }

  useEffect(() => {
    if (data) {
      setLoading(false);

      if (data.checklist) {
        setExperimentLaunchChecklist(data.checklist.tasks);
        setHiddenBuiltInItems(data.checklist.hiddenBuiltInItems ?? []);
      }
    }
  }, [data]);

  return (
    <ModalStandard
      trackingEventModalType=""
      open={true}
      close={close}
      size="lg"
      header={`${checklist?.id ? "Edit" : "Add"} Experiment Pre-Launch Checklist${
        projectParams?.projectName ? ` for ${projectParams.projectName}` : ""
      }`}
      cta="Confirm"
      submit={() => handleSubmit()}
    >
      {loading ? (
        <LoadingSpinner />
      ) : (
        <Flex direction="column" gap="6">
          <Text as="p">
            Experiments must complete these tasks before they can start
            {projectParams?.projectName
              ? ", in this Project only"
              : ", unless their Project has its own checklist"}
          </Text>
          <Flex direction="column" gap="3">
            <Box>
              <Heading as="h4" size="sm" mb="1">
                Built-in Items
              </Heading>
              <Text as="p" color="text-mid">
                Uncheck any your experiments don&apos;t need
              </Text>
            </Box>
            <Flex direction="column" gap="3">
              {builtInChecklistItemKeyValidator.options.map((key) => (
                <Checkbox
                  key={key}
                  label={BUILT_IN_CHECKLIST_ITEM_LABELS[key]}
                  description={
                    key === "sdkConnection"
                      ? "Always required for Visual Editor and URL Redirect experiments"
                      : undefined
                  }
                  value={!hiddenBuiltInItems.includes(key)}
                  setValue={(shown) =>
                    setHiddenBuiltInItems((prev) =>
                      shown ? prev.filter((k) => k !== key) : [...prev, key],
                    )
                  }
                />
              ))}
            </Flex>
            <HelperText status="info">
              Bandits always require every built-in item
            </HelperText>
          </Flex>
          <Flex direction="column" gap="3">
            <Heading as="h4" size="sm" mb="0">
              Custom Tasks
            </Heading>
            {experimentLaunchChecklist.length ? (
              <SortableExperimentChecklist
                experimentLaunchChecklist={experimentLaunchChecklist}
                setExperimentLaunchChecklist={setExperimentLaunchChecklist}
              />
            ) : (
              <Text color="text-low">No custom tasks yet</Text>
            )}
            {newTaskInput ? (
              <NewExperimentChecklistItem
                experimentLaunchChecklist={experimentLaunchChecklist}
                setExperimentLaunchChecklist={setExperimentLaunchChecklist}
                newTaskInput={newTaskInput}
                setNewTaskInput={setNewTaskInput}
                projectId={projectParams?.projectId}
              />
            ) : (
              <Box>
                <Button
                  variant="ghost"
                  icon={<PiPlusBold />}
                  onClick={() =>
                    setNewTaskInput({ task: "", completionType: "manual" })
                  }
                >
                  Add task
                </Button>
              </Box>
            )}
          </Flex>
        </Flex>
      )}
    </ModalStandard>
  );
}
