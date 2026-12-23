import { useState } from "react";
import { SDKLanguage } from "shared/types/sdk-connection";
import useOrgSettings from "@/hooks/useOrgSettings";
import Text from "@/ui/Text";
import CodeImplementation, {
  SDKLanguageSelect,
  connectionLanguageGroups,
  snippetVersion,
  useSnippetLanguages,
} from "@/components/SyntaxHighlighting/Snippets/CodeImplementation";
import Code from "@/components/SyntaxHighlighting/Code";
import {
  getAddAttributeCode,
  getSetAttributesCode,
  sha256,
} from "@/components/SyntaxHighlighting/Snippets/TargetingAttributeCodeSnippet";
import { languageMapping } from "@/components/Features/SDKConnections/SDKLanguageLogo";

// No-code and edge SDKs set attributes another way, so they have no snippet.
const SNIPPET_LANGUAGES = (
  Object.keys(languageMapping) as SDKLanguage[]
).filter((language) => getSetAttributesCode(language, {}) !== null);

// SDK Connection languages in these projects are listed first.
export default function AddAttributeSnippet({
  property,
  value,
  projects,
  nested = false,
  secure = false,
}: {
  property: string;
  value: unknown;
  projects: string[];
  nested?: boolean;
  secure?: boolean;
}) {
  const [pickedLanguage, setPickedLanguage] = useState<SDKLanguage | null>(
    null,
  );
  const { secureAttributeSalt = "" } = useOrgSettings();
  const { connections, connected, other } = useSnippetLanguages(
    SNIPPET_LANGUAGES,
    projects,
  );
  const language = pickedLanguage ?? connected[0] ?? "javascript";
  const matching = connections.filter((c) => c.languages.includes(language));
  const version = snippetVersion(connections, language);
  const hashed =
    secure && matching.some((c) => c.hashSecureAttributes)
      ? Array.isArray(value)
        ? value.map((v) => sha256(String(v), secureAttributeSalt))
        : sha256(String(value), secureAttributeSalt)
      : value;
  const sdkCode = getAddAttributeCode(language, property, {
    version,
    value: hashed,
    nested,
  });

  return (
    <CodeImplementation
      picker={
        <SDKLanguageSelect
          value={language}
          setValue={setPickedLanguage}
          groups={connectionLanguageGroups(connected, other)}
        />
      }
    >
      {sdkCode && (
        <Code
          language={sdkCode.snippet.language}
          filename={sdkCode.snippet.filename}
          code={sdkCode.snippet.code}
          highlightLine={sdkCode.highlightLine}
        />
      )}
      {hashed !== value && (
        <Text size="sm" color="text-low">
          Shown hashed with your organization&apos;s salt, because an SDK
          Connection for this language hashes secure attributes. Hash your real
          values the same way before passing them in.
        </Text>
      )}
    </CodeImplementation>
  );
}
