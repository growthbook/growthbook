import { Flex } from "@radix-ui/themes";
import SelectField from "@/components/Forms/SelectField";
import Text from "@/ui/Text";

const LABELS = {
  "before-original": "Before original",
  "after-original": "After original",
  first: "First",
  last: "Last",
};

export type RulePosition = keyof typeof LABELS;

function NextToOriginalIcon({ before }: { before: boolean }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      aria-hidden
      style={{
        flexShrink: 0,
        alignSelf: "center",
        transform: before ? "scaleY(-1)" : undefined,
      }}
    >
      <rect y="1" width="9" height="5" rx="1" fill="var(--gray-a7)" />
      <rect y="9" width="9" height="6" rx="1.5" fill="var(--gray-11)" />
      <path
        d="M11.25 2.5C15.75 5.5 15.75 10 11.25 13.5M11.25 9.75v3.75H15"
        fill="none"
        stroke="var(--gray-11)"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function RulePositionIcon({ position }: { position: RulePosition }) {
  if (position === "before-original" || position === "after-original") {
    return <NextToOriginalIcon before={position === "before-original"} />;
  }
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      aria-hidden
      style={{
        flexShrink: 0,
        alignSelf: "center",
        transform: position === "first" ? "scaleY(-1)" : undefined,
      }}
    >
      <rect width="11" height="4" rx="1" fill="var(--gray-a7)" />
      <rect y="5.25" width="11" height="4" rx="1" fill="var(--gray-a7)" />
      <rect x="4" y="9" width="12" height="7" rx="1.5" fill="var(--gray-11)" />
    </svg>
  );
}

export default function RulePositionSelect({
  value,
  setValue,
  options,
  disabled = false,
}: {
  value: RulePosition;
  setValue: (value: RulePosition) => void;
  options: RulePosition[];
  disabled?: boolean;
}) {
  const wide = options.some((o) => LABELS[o].endsWith("original"));
  return (
    <Flex align="baseline" gap="2">
      <Text as="label" htmlFor="new-rule-position" weight="medium" mb="0">
        Position
      </Text>
      <SelectField
        id="new-rule-position"
        size="md"
        value={value}
        onChange={(v) => setValue(v as RulePosition)}
        options={options.map((o) => ({ value: o, label: LABELS[o] }))}
        formatOptionLabel={(option) => (
          <Flex align="baseline" gap="2">
            <RulePositionIcon position={option.value as RulePosition} />
            {option.label}
          </Flex>
        )}
        sort={false}
        isSearchable={false}
        disabled={disabled}
        containerStyle={{ width: wide ? 176 : 116, marginBottom: 0 }}
      />
    </Flex>
  );
}
