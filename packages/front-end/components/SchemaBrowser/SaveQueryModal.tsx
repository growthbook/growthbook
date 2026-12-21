import { useForm } from "react-hook-form";
import { TestQueryRow } from "shared/types/integrations";
import { Flex } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import Field from "@/components/Forms/Field";
import Callout from "@/ui/Callout";

export interface Props {
  close: () => void;
  sql: string;
  datasourceId: string;
  results: TestQueryRow[];
  dateLastRan?: Date;
  onSave?: () => void;
}

interface SaveQueryFormData {
  name: string;
  description: string;
}

export default function SaveQueryModal({
  close,
  sql,
  datasourceId,
  dateLastRan,
  results,
  onSave,
}: Props) {
  const { apiCall } = useAuth();

  const form = useForm<SaveQueryFormData>({
    defaultValues: {
      name: "",
      description: "",
    },
  });

  const flush = { marginBottom: 0 };

  return (
    <ModalStandard
      trackingEventModalType="save-query"
      open
      header="Save Query"
      submit={validatedSubmit(form, async (data) => {
        await apiCall("/saved-queries", {
          method: "POST",
          body: JSON.stringify({
            name: data.name,
            description: data.description || undefined,
            sql,
            datasourceId,
            dateLastRan,
            results,
          }),
        });
        onSave?.();
      })}
      close={close}
      size="lg"
      cta="Save Query"
      ctaEnabled={!!form.watch("name")}
    >
      <Flex direction="column" gap="4">
        <Field
          label="Query Name"
          placeholder="Enter a name for your query"
          required
          {...form.register("name", { required: "Query name is required" })}
          containerStyle={flush}
        />

        <Field
          label="Description"
          placeholder="Enter a description (optional)"
          textarea
          minRows={2}
          {...form.register("description")}
          containerStyle={flush}
        />

        {results.length > 0 && (
          <Callout status="info">
            {results.length} row{results.length !== 1 ? "s" : ""} will be saved
            with this query
          </Callout>
        )}
      </Flex>
    </ModalStandard>
  );
}
