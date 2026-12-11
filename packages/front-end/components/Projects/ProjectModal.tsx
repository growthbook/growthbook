import { ProjectInterface } from "shared/types/project";
import { MAX_DESCRIPTION_LENGTH } from "shared/constants";
import { useForm } from "react-hook-form";
import { postProjectValidator, putProjectValidator } from "shared/validators";
import { useRestApiCall } from "@/services/restApi";
import Field from "@/components/Forms/Field";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import SelectOwner from "@/components/Owner/SelectOwner";
import { useEnvironments } from "@/services/features";
import MultiSelectField from "@/ui/MultiSelectField";

export default function ProjectModal({
  existing,
  close,
  onSuccess,
}: {
  existing: Partial<ProjectInterface>;
  close: () => void;
  onSuccess: () => Promise<void>;
}) {
  const form = useForm<Partial<ProjectInterface>>({
    defaultValues: {
      name: existing.name || "",
      description: existing.description || "",
      publicId: existing.publicId || "",
      owner: existing.owner || "",
      defaultVisibleFeatureEnvironments:
        existing.defaultVisibleFeatureEnvironments ?? [],
    },
  });
  const restApiCall = useRestApiCall();
  const environments = useEnvironments();
  const { dirtyFields } = form.formState;

  return (
    <ModalStandard
      trackingEventModalType=""
      open={true}
      close={close}
      header={existing.id ? "Edit Project" : "Create Project"}
      submit={validatedSubmit(form, async (value) => {
        const body = {
          name: value.name || "",
          description: value.description,
          // Blank auto-generates on create but is left unset on edit, since
          // SDK payloads fall back to the Project ID until one is set.
          publicId: value.publicId || undefined,
          owner: value.owner,
          defaultVisibleFeatureEnvironments:
            dirtyFields.defaultVisibleFeatureEnvironments
              ? value.defaultVisibleFeatureEnvironments
              : undefined,
        };
        if (existing.id) {
          await restApiCall(putProjectValidator, {
            params: { id: existing.id },
            body,
          });
        } else {
          await restApiCall(postProjectValidator, { body });
        }
        await onSuccess();
      })}
    >
      <Field label="Name" maxLength={30} required {...form.register("name")} />
      <Field
        label="Public ID"
        maxLength={64}
        pattern="^[a-z0-9-]+$"
        // The API can't clear a Public ID, so once set it stays required.
        required={!!existing.publicId}
        placeholder={
          existing.id ? undefined : "Auto-generated from name if left blank"
        }
        helpText={
          "A URL-safe identifier that can be included in SDK payloads. Uses lowercase letters, numbers, and dashes only." +
          (existing.id && !existing.publicId
            ? ` If left blank, SDK payloads use ${existing.id}.`
            : "")
        }
        {...form.register("publicId")}
      />
      <Field
        label="Description"
        maxLength={MAX_DESCRIPTION_LENGTH}
        minRows={3}
        maxRows={8}
        textarea={true}
        {...form.register("description")}
      />
      <MultiSelectField
        label="Default environments on Feature Flag detail pages"
        placeholder="All environments"
        helpText="Leave empty to show all applicable environments."
        value={form.watch("defaultVisibleFeatureEnvironments") ?? []}
        options={environments.map(({ id }) => ({ label: id, value: id }))}
        onChange={(value) =>
          form.setValue("defaultVisibleFeatureEnvironments", value, {
            shouldDirty: true,
          })
        }
      />
      {existing.id && (
        <SelectOwner
          placeholder="Optional"
          value={form.watch("owner") || ""}
          onChange={(v) => form.setValue("owner", v)}
        />
      )}
    </ModalStandard>
  );
}
