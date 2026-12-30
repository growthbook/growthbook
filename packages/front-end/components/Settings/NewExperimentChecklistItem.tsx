import { Flex } from "@radix-ui/themes";
import { ChecklistTask } from "shared/types/experimentLaunchChecklist";
import { useDefinitions } from "@/services/DefinitionsContext";
import Field from "@/components/Forms/Field";
import SelectField from "@/components/Forms/SelectField";
import Button from "@/ui/Button";
import Checkbox from "@/ui/Checkbox";
import Tooltip from "@/ui/Tooltip";

type AutoChecklistOption = {
  value: string;
  label: string;
  customFieldId?: string;
  propertyKey?:
    | "hypothesis"
    | "screenshots"
    | "description"
    | "project"
    | "tag"
    | "customField"
    | "prerequisiteTargeting"
    | "schedule";
};

// Prefix https:// when no scheme is present. Only the scheme is lower-cased;
// the rest of the URL keeps its casing since paths/query strings are
// case-sensitive (e.g. Google Drive links). See #6237.
export function normalizeChecklistTaskUrl(rawValue: string): string {
  const match = rawValue.match(/^(https?):\/\//i);
  if (match) {
    return match[1].toLowerCase() + "://" + rawValue.slice(match[0].length);
  }
  return "https://" + rawValue;
}

export default function NewExperimentChecklistItem({
  experimentLaunchChecklist,
  setExperimentLaunchChecklist,
  newTaskInput,
  setNewTaskInput,
  projectId,
}: {
  experimentLaunchChecklist: ChecklistTask[];
  setExperimentLaunchChecklist: (checklist: ChecklistTask[]) => void;
  newTaskInput: ChecklistTask;
  setNewTaskInput: (task: ChecklistTask | undefined) => void;
  // Set for a Project's checklist.
  projectId?: string;
}) {
  const { customFields } = useDefinitions();
  const autoChecklistOptions: AutoChecklistOption[] = [
    {
      value: "Add a descriptive hypothesis for this experiment",
      label: "Add a descriptive hypothesis for this experiment",
      propertyKey: "hypothesis",
    },
    {
      value: "Upload a screenshot for each variation of the experiment",
      label: "Upload a screenshot for each variation of the experiment",
      propertyKey: "screenshots",
    },
    {
      value: "Add a description for this experiment",
      label: "Add a description for this experiment",
      propertyKey: "description",
    },
    {
      value: "Add this experiment to a project",
      label: "Add this experiment to a project",
      propertyKey: "project",
    },
    {
      value: "Add at least 1 tag to this experiment",
      label: "Add at least 1 tag to this experiment",
      propertyKey: "tag",
    },
    {
      value: "Ensure prerequisite targeting is set for this experiment",
      label: "Ensure prerequisite targeting is set for this experiment",
      propertyKey: "prerequisiteTargeting",
    },
    {
      value: "Add scheduled start date to experiment",
      label: "Add scheduled start date to experiment",
      propertyKey: "schedule",
    },
  ];

  function addNewTask(newTaskInput: ChecklistTask) {
    setExperimentLaunchChecklist([...experimentLaunchChecklist, newTaskInput]);
    setNewTaskInput(undefined);
  }

  // Only fields an experiment here can hold a value for.
  const customChecklistOptions: AutoChecklistOption[] = customFields
    .filter(
      (field) =>
        field.active !== false &&
        field.sections?.includes("experiment") &&
        (!projectId ||
          !field.projects?.length ||
          field.projects.includes(projectId)),
    )
    .map((field) => ({
      value: `Add a value for "${field.name}"`,
      label: `Add a value for "${field.name}"`,
      customFieldId: field.id,
      propertyKey: "customField",
    }));

  const combinedChecklistOptions = [
    ...autoChecklistOptions,
    ...customChecklistOptions,
  ];

  const pickable = combinedChecklistOptions.filter(
    (option) => !experimentLaunchChecklist.some((t) => t.task === option.value),
  );

  return (
    <Flex direction="column" gap="4">
      <SelectField
        label="Add custom task"
        placeholder="Choose a predefined task or type your own"
        value={newTaskInput.task}
        options={pickable.map(({ value, label }) => ({ value, label }))}
        createable
        keepCreatableWhenEmpty
        sort={false}
        onChange={(value) => {
          const option = pickable.find((o) => o.value === value);
          setNewTaskInput(
            option
              ? {
                  task: option.value,
                  completionType: "auto",
                  customFieldId: option.customFieldId ?? "",
                  propertyKey: option.propertyKey,
                  blockStart: newTaskInput.blockStart,
                }
              : {
                  task: value,
                  completionType: "manual",
                  blockStart: newTaskInput.blockStart,
                },
          );
        }}
        containerStyle={{ marginBottom: 0 }}
      />
      {newTaskInput.task && newTaskInput.completionType === "manual" ? (
        <Field
          label="URL"
          type="url"
          helpText="Optional: a page that helps your team complete this task"
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addNewTask(newTaskInput);
            }
          }}
          onChange={(e) => {
            setNewTaskInput({
              ...newTaskInput,
              url: e.target.value
                ? normalizeChecklistTaskUrl(e.target.value)
                : undefined,
            });
          }}
          containerStyle={{ marginBottom: 0 }}
        />
      ) : null}
      <Checkbox
        label="Block the start until this task is done"
        description="It can't be bypassed when starting an experiment."
        weight="regular"
        value={!!newTaskInput.blockStart}
        setValue={(blockStart) =>
          setNewTaskInput({ ...newTaskInput, blockStart })
        }
      />
      <Flex gap="3" align="center" justify="end">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setNewTaskInput(undefined)}
        >
          Cancel
        </Button>
        <Tooltip
          content="Choose or type a task first"
          enabled={!newTaskInput.task}
        >
          <Button
            variant="soft"
            size="sm"
            disabled={!newTaskInput.task}
            onClick={() => addNewTask(newTaskInput)}
          >
            Add task
          </Button>
        </Tooltip>
      </Flex>
    </Flex>
  );
}
