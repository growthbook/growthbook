import { FeatureInterface } from "shared/types/feature";
import { useState } from "react";
import { SDKLanguage } from "shared/types/sdk-connection";
import { Flex } from "@radix-ui/themes";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
import { DocLink } from "@/components/DocLink";
import BooleanFeatureCodeSnippet from "@/components/SyntaxHighlighting/Snippets/BooleanFeatureCodeSnippet";
import MultivariateFeatureCodeSnippet from "@/components/SyntaxHighlighting/Snippets/MultivariateFeatureCodeSnippet";
import CodeImplementation, {
  SDKLanguageSelect,
  connectionLanguageGroups,
  useSnippetLanguages,
} from "@/components/SyntaxHighlighting/Snippets/CodeImplementation";
import { languageMapping } from "./SDKConnections/SDKLanguageLogo";
import InitialSDKConnectionForm from "./SDKConnections/InitialSDKConnectionForm";

const FEATURE_LANGUAGES = (
  Object.keys(languageMapping) as SDKLanguage[]
).filter((l) => l !== "other");

export interface Props {
  feature: FeatureInterface;
  first: boolean;
  close: () => void;
}

export default function FeatureImplementationModal({
  feature,
  close,
  first = true,
}: Props) {
  const [pickedLanguage, setPickedLanguage] = useState<SDKLanguage | null>(
    null,
  );
  const [fullSnippet, setFullSnippet] = useState(false);
  const { connected, other } = useSnippetLanguages(
    FEATURE_LANGUAGES,
    feature.project ? [feature.project] : [],
  );
  const language = pickedLanguage ?? connected[0] ?? "javascript";

  if (fullSnippet) {
    return <InitialSDKConnectionForm close={close} feature={feature} />;
  }

  const data = languageMapping[language];

  return (
    <ModalStandard
      trackingEventModalType=""
      open={true}
      close={close}
      size="lg"
      closeCta="Close"
      header="Feature Implementation"
    >
      <Flex direction="column" gap="4">
        {first && (
          <Text as="p" mb="0">
            Congratulations on adding your first feature!
          </Text>
        )}
        <CodeImplementation
          picker={
            <SDKLanguageSelect
              value={language}
              setValue={setPickedLanguage}
              groups={connectionLanguageGroups(connected, other)}
            />
          }
        >
          <Text as="p" mb="0" color="text-mid">
            Read the{" "}
            <DocLink docSection={data.docs}>{data.label} SDK docs</DocLink> or
            view a{" "}
            <Link onClick={() => setFullSnippet(true)}>
              complete implementation example
            </Link>
          </Text>
          {feature.valueType === "boolean" ? (
            <BooleanFeatureCodeSnippet
              language={language}
              featureId={feature.id}
            />
          ) : (
            <MultivariateFeatureCodeSnippet
              language={language}
              featureId={feature.id}
              valueType={feature.valueType}
            />
          )}
        </CodeImplementation>
      </Flex>
    </ModalStandard>
  );
}
