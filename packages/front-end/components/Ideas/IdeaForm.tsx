import { FC } from "react";
import { IdeaInterface } from "shared/types/idea";
import { useForm } from "react-hook-form";
import { Flex } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import TagsInput from "@/components/Tags/TagsInput";
import Field from "@/components/Forms/Field";
import SelectField from "@/components/Forms/SelectField";

const IdeaForm: FC<{
  idea: Partial<IdeaInterface>;
  mutate: () => void;
  close: () => void;
}> = ({ idea, close, mutate }) => {
  const { refreshTags, project, projects } = useDefinitions();

  const form = useForm({
    defaultValues: {
      text: idea.text || "",
      tags: idea.tags || [],
      project: idea.project || project || "",
    },
  });

  const edit = !!idea.id;

  const { apiCall } = useAuth();
  const submit = validatedSubmit(form, async (value) => {
    const body = {
      ...value,
    };

    await apiCall<{ status: number; message?: string }>(
      edit ? `/idea/${idea.id}` : `/ideas`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
    mutate();
    refreshTags(value.tags);
  });

  const flush = { marginBottom: 0 };
  return (
    <ModalStandard
      trackingEventModalType=""
      header={edit ? "Edit Idea" : "New Idea"}
      close={close}
      open={true}
      submit={submit}
      cta={edit ? "Save" : "Create"}
    >
      <Flex direction="column" gap="4">
        <Field
          label="Idea"
          required
          markRequired
          placeholder="e.g. A shorter signup form will raise conversions"
          {...form.register("text")}
          helpText="You'll be able to add more details later"
          containerStyle={flush}
        />
        {edit && (
          <SelectField
            label="Project"
            options={projects.map((p) => ({ label: p.name, value: p.id }))}
            isClearable
            placeholder="None"
            value={form.watch("project")}
            onChange={(value) => form.setValue("project", value)}
            containerStyle={flush}
          />
        )}
        <TagsInput
          label="Tags"
          size="md"
          legacyLabelFormatting={false}
          value={form.watch("tags")}
          onChange={(tags) => form.setValue("tags", tags)}
        />
      </Flex>
    </ModalStandard>
  );
};

export default IdeaForm;
