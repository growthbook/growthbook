import { Flex } from "@radix-ui/themes";
import { SDKLanguage } from "shared/types/sdk-connection";
import RadioCards from "@/ui/RadioCards";
import Text from "@/ui/Text";
import { SDKLanguageGroup } from "@/components/SyntaxHighlighting/Snippets/CodeImplementation";
import { languageMapping } from "./SDKLanguageLogo";

// For a page whose main choice is the SDK: every option in view, in a grid
// like the Data Source picker's, under its group's heading.
export default function SDKLanguageGrid({
  value,
  setValue,
  groups,
}: {
  value: SDKLanguage | undefined;
  setValue: (language: SDKLanguage) => void;
  groups: SDKLanguageGroup[];
}) {
  return (
    <Flex direction="column" gap="5">
      {groups
        .filter((g) => g.languages.length > 0)
        .map((g) => (
          <Flex key={g.label} direction="column" gap="2">
            <Text weight="semibold" color="text-mid">
              {g.label}
            </Text>
            <RadioCards
              columns={{ initial: "2", sm: "3", md: "4" }}
              width="100%"
              align="center"
              labelSize="md"
              labelWeight="medium"
              value={value && g.languages.includes(value) ? value : ""}
              setValue={(v) => {
                const picked = g.languages.find((l) => l === v);
                if (picked) setValue(picked);
              }}
              options={g.languages.map((l) => {
                const { Icon, color, label } = languageMapping[l];
                return {
                  value: l,
                  label,
                  avatar: (
                    <Icon style={{ color, fontSize: 24, flexShrink: 0 }} />
                  ),
                };
              })}
            />
          </Flex>
        ))}
    </Flex>
  );
}
