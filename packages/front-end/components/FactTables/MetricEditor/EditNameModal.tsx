import { useForm, useWatch } from "react-hook-form";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import TextField from "@/ui/TextField";

export default function EditNameModal({
  name,
  save,
  close,
}: {
  name: string;
  save: (name: string) => Promise<void>;
  close: () => void;
}) {
  const form = useForm({ defaultValues: { name } });
  const blank = !useWatch({ control: form.control, name: "name" }).trim();
  return (
    <ModalStandard
      trackingEventModalType=""
      header="Edit Name"
      open
      close={close}
      cta="Save"
      ctaEnabled={!blank}
      ctaDisabledReason="Enter a name"
      submit={validatedSubmit(form, (data) => save(data.name.trim()))}
    >
      <TextField label="Name" autoFocus required {...form.register("name")} />
    </ModalStandard>
  );
}
