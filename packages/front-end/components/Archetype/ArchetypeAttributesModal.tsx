import React, { FC } from "react";
import { MAX_DESCRIPTION_LENGTH } from "shared/constants";
import { useForm } from "react-hook-form";
import { ArchetypeInterface } from "shared/types/archetype";
import { Flex } from "@radix-ui/themes";
import Field from "@/components/Forms/Field";
import AttributeForm from "@/components/Archetype/AttributeForm";
import { useAuth } from "@/services/auth";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import MultiSelectField from "@/ui/MultiSelectField";
import { useDefinitions } from "@/services/DefinitionsContext";
import useProjectOptions from "@/hooks/useProjectOptions";
import { useEnvironments } from "@/services/features";
import Checkbox from "@/ui/Checkbox";

const ArchetypeAttributesModal: FC<{
  close: () => void;
  header: string;
  initialValues?: Partial<ArchetypeInterface>;
  source?: string;
}> = ({ close, header, initialValues, source }) => {
  const form = useForm<{
    name: string;
    description: string;
    attributes: string;
    isPublic: boolean;
    projects: string[];
    environments: string[];
  }>({
    defaultValues: {
      name: initialValues?.name || "",
      description: initialValues?.description || "",
      attributes: initialValues?.attributes || "",
      isPublic: initialValues?.isPublic ?? true,
      projects: initialValues?.projects || [],
      environments: initialValues?.environments || [],
    },
  });

  const { apiCall } = useAuth();
  const { project, projects } = useDefinitions();
  const environments = useEnvironments();
  const permissionsUtil = usePermissionsUtil();
  const hasPermissionToAddEditArchetypes =
    permissionsUtil.canCreateArchetype({
      projects: initialValues?.projects ? initialValues.projects : [project],
    }) ||
    permissionsUtil.canUpdateArchetype(
      {
        projects: initialValues?.projects ? initialValues.projects : [project],
      },
      {},
    );
  const permissionRequired = (project: string) => {
    return initialValues?.id
      ? permissionsUtil.canUpdateArchetype(
          { projects: initialValues?.projects },
          { projects: [project] },
        )
      : permissionsUtil.canCreateArchetype({ projects: [project] });
  };

  const projectOptions = useProjectOptions(
    permissionRequired,
    form.watch("projects") || [],
  );

  const flush = { marginBottom: 0 };
  return (
    <ModalStandard
      trackingEventModalType="add-edit-archetype"
      trackingEventModalSource={source}
      open={true}
      close={close}
      closeCta={hasPermissionToAddEditArchetypes ? undefined : "Close"}
      cta="Save Archetype"
      submit={
        hasPermissionToAddEditArchetypes
          ? validatedSubmit(form, async (data) => {
              if (initialValues?.id) {
                await apiCall(`/archetype/${initialValues.id}`, {
                  method: "PUT",
                  body: JSON.stringify({ ...data }),
                });
              } else {
                await apiCall("/archetype/", {
                  method: "POST",
                  body: JSON.stringify({ ...data }),
                });
              }
            })
          : undefined
      }
      header={header}
    >
      {!hasPermissionToAddEditArchetypes ? (
        <div>
          You do not have permission to add or edit archetypes. Please contact
          your account administrator.
        </div>
      ) : (
        <Flex direction="column" gap="6">
          <Flex direction="column" gap="4">
            <Field
              label={"Name"}
              required={true}
              {...form.register("name")}
              containerStyle={flush}
            />
            <Field
              label={"Description"}
              maxLength={MAX_DESCRIPTION_LENGTH}
              {...form.register("description")}
              textarea
              containerStyle={flush}
            />
            {projects?.length > 0 && (
              <MultiSelectField
                legacyHeight
                label={<>Projects </>}
                placeholder="All Projects"
                value={form.watch("projects")}
                options={projectOptions}
                onChange={(v) => form.setValue("projects", v)}
                customClassName="label-overflow-ellipsis"
                helpText="Assign this archetype to specific projects"
                containerStyle={flush}
              />
            )}
            {environments.length > 0 && (
              <MultiSelectField
                label="Environments"
                placeholder="All environments"
                value={form.watch("environments")}
                options={environments.map((env) => ({
                  label: env.id,
                  value: env.id,
                }))}
                onChange={(v) => form.setValue("environments", v)}
                helpText="Limit this archetype to specific environments. Leave empty to show it in all environments."
                containerStyle={flush}
              />
            )}
          </Flex>
          <Checkbox
            id="public"
            label="Make archetype public"
            description="Allow other team members to see this archetypal user for testing"
            value={form.watch("isPublic")}
            setValue={(v) => form.setValue("isPublic", v)}
          />
          <AttributeForm
            attributeValues={
              form.watch("attributes")
                ? JSON.parse(form.watch("attributes"))
                : {}
            }
            useJSONButton={false}
            onChange={(v) => {
              form.setValue("attributes", JSON.stringify(v));
            }}
          />
        </Flex>
      )}
    </ModalStandard>
  );
};

export default ArchetypeAttributesModal;
