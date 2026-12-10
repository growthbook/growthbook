import { Fragment, ReactNode } from "react";
import { Flex } from "@radix-ui/themes";
import { PiCode } from "react-icons/pi";
import {
  SDKConnectionInterface,
  SDKLanguage,
} from "shared/types/sdk-connection";
import { getLatestSDKVersion } from "shared/sdk-versioning";
import { paddedVersionString } from "@growthbook/growthbook";
import Text from "@/ui/Text";
import {
  Select,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
} from "@/ui/Select";
import SDKLanguageLogo, {
  LanguageType,
  languageMapping,
} from "@/components/Features/SDKConnections/SDKLanguageLogo";
import useSDKConnections from "@/hooks/useSDKConnections";

// The languages of SDK Connections in these projects come first; any project
// when none are given.
export function useSnippetLanguages(
  supported: SDKLanguage[],
  projects: string[] = [],
) {
  const { data } = useSDKConnections();
  const connections = (data?.connections ?? []).filter(
    (c) =>
      !c.archived &&
      (!projects.length ||
        !c.projects.length ||
        c.projects.some((p) => projects.includes(p))),
  );
  const connected = [
    ...new Set(connections.flatMap((c) => c.languages)),
  ].filter((l) => supported.includes(l));
  const other = supported.filter((l) => !connected.includes(l));
  return { connections, connected, other };
}

// The newest version among this language's connections. Versions only change
// the code at a few cutoffs, so this is also every connection's code when they
// all fall on the same side of one.
export function snippetVersion(
  connections: SDKConnectionInterface[],
  language: SDKLanguage,
) {
  return (
    connections
      .filter((c) => c.languages.includes(language))
      // A multi-language connection's version isn't specific to this language.
      .flatMap((c) => (c.languages.length === 1 && c.sdkVersion) || [])
      .sort((a, b) =>
        paddedVersionString(b).localeCompare(paddedVersionString(a)),
      )[0] ?? getLatestSDKVersion(language)
  );
}

export type SDKLanguageGroup = { label: string; languages: SDKLanguage[] };

// Your connections' languages, then the rest, each labeled by where it's from.
export function connectionLanguageGroups(
  connected: SDKLanguage[],
  other: SDKLanguage[] = [],
  connectedLabel = "Your SDK Connections",
): SDKLanguageGroup[] {
  return [
    { label: connectedLabel, languages: connected },
    {
      label: connected.length ? "Other languages" : "All languages",
      languages: other,
    },
  ];
}

const TYPE_GROUPS: { type: LanguageType; label: string }[] = [
  { type: "frontend", label: "Web" },
  { type: "backend", label: "Server" },
  { type: "mobile", label: "Mobile and devices" },
  { type: "edge", label: "Edge" },
  { type: "nocode", label: "No-code" },
  { type: "other", label: "Other" },
];

// Every SDK, grouped by where it runs.
export function typeLanguageGroups({
  includeOther = false,
  limit,
}: { includeOther?: boolean; limit?: SDKLanguage[] } = {}): SDKLanguageGroup[] {
  const all = (Object.keys(languageMapping) as SDKLanguage[]).filter(
    (l) => (includeOther || l !== "other") && (!limit || limit.includes(l)),
  );
  return TYPE_GROUPS.map(({ type, label }) => ({
    label,
    languages: all.filter((l) => languageMapping[l].type === type),
  }));
}

export function SDKLanguageSelect({
  value,
  setValue,
  groups,
  label,
  size = "sm",
  placeholder,
}: {
  value: SDKLanguage | undefined;
  setValue: (language: SDKLanguage) => void;
  groups: SDKLanguageGroup[];
  label?: string;
  size?: "sm" | "md";
  placeholder?: string;
}) {
  const shown = groups.filter((g) => g.languages.length > 0);
  const all = shown.flatMap((g) => g.languages);
  return (
    <Select
      size={size}
      label={label}
      aria-label={label ? undefined : "SDK language"}
      value={value}
      placeholder={placeholder}
      setValue={(v) => {
        const picked = all.find((l) => l === v);
        if (picked) setValue(picked);
      }}
    >
      {shown.map((g, i) => (
        <Fragment key={g.label}>
          {i > 0 && <SelectSeparator />}
          <SelectGroup>
            <SelectLabel>{g.label}</SelectLabel>
            {g.languages.map((l) => (
              <SelectItem
                key={l}
                value={l}
                textValue={languageMapping[l].label}
              >
                <SDKLanguageLogo language={l} size={14} showLabel hideExtra />
              </SelectItem>
            ))}
          </SelectGroup>
        </Fragment>
      ))}
    </Select>
  );
}

// How to use something in your app's code: a title and language picker on one
// line, then the code, with no frame of its own.
export default function CodeImplementation({
  title = "In your app",
  picker,
  children,
}: {
  title?: ReactNode;
  picker?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Flex direction="column" gap="2">
      <Flex align="center" justify="between" gap="2" wrap="wrap">
        <Flex align="center" gap="2">
          <PiCode />
          <Text weight="semibold" color="text-mid">
            {title}
          </Text>
        </Flex>
        {picker}
      </Flex>
      {children}
    </Flex>
  );
}
