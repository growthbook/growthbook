import { UseFormReturn } from "react-hook-form";
import { SdkFormValues } from "@/pages/setup";
import RadioGroup from "@/ui/RadioGroup";
import {
  SDKLanguageSelect,
  typeLanguageGroups,
} from "@/components/SyntaxHighlighting/Snippets/CodeImplementation";

interface Props {
  connection: string | null;
  form: UseFormReturn<SdkFormValues, unknown>;
}

const InitiateConnectionPage = ({ connection, form }: Props) => {
  return (
    <div className="mt-5" style={{ padding: "0px 57px" }}>
      <h4>Select your SDK Language</h4>
      <div className="form-group">
        <SDKLanguageSelect
          size="md"
          value={form.watch("languages")[0]}
          setValue={(language) => {
            if (connection) return;
            form.setValue("languages", [language]);
          }}
          groups={typeLanguageGroups({
            limit: ["react", "javascript", "nodejs", "nocode-other"],
          })}
        />
      </div>
      <div>
        <h4>
          Which environment do you want to set up first for your app or website?
        </h4>
        <RadioGroup
          value={form.watch("environment")}
          setValue={(val) => form.setValue("environment", val)}
          disabled={!!connection}
          options={[
            { value: "dev", label: "Dev" },
            { value: "staging", label: "Staging" },
            { value: "production", label: "Production" },
          ]}
        />
      </div>
    </div>
  );
};

export default InitiateConnectionPage;
