import { Fragment } from "react";
import { Box, Flex } from "@radix-ui/themes";
import SelectField from "@/components/Forms/SelectField";
import Text from "@/ui/Text";

export type RulePosition =
  | "before-original"
  | "after-original"
  | "after-card"
  | "first"
  | "last";

export type RulePositionOption = { value: RulePosition; label: string };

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
  const between = position === "after-card";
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
      <rect
        y={between ? 12 : 5.25}
        width="11"
        height="4"
        rx="1"
        fill="var(--gray-a7)"
      />
      <rect
        x="4"
        y={between ? 4.5 : 9}
        width="12"
        height="7"
        rx="1.5"
        fill="var(--gray-11)"
      />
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
  options: RulePositionOption[];
  disabled?: boolean;
}) {
  const renderOption = ({ value, label }: { value: string; label: string }) => (
    <Flex align="baseline" gap="2">
      <RulePositionIcon position={value as RulePosition} />
      {label}
    </Flex>
  );
  return (
    <Flex align="baseline" gap="2">
      <Text as="label" htmlFor="new-rule-position" weight="medium" mb="0">
        Position
      </Text>
      <Box>
        <SelectField
          id="new-rule-position"
          size="md"
          value={value}
          onChange={(v) => setValue(v as RulePosition)}
          options={options}
          formatOptionLabel={renderOption}
          sort={false}
          isSearchable={false}
          disabled={disabled}
          containerStyle={{ marginBottom: 0 }}
        />
        {/* Holds the select at its longest option's width */}
        <Box
          aria-hidden
          height="0"
          overflow="hidden"
          pl="3"
          pr="7"
          style={{ visibility: "hidden", whiteSpace: "nowrap" }}
        >
          {options.map((o) => (
            <Fragment key={o.value}>{renderOption(o)}</Fragment>
          ))}
        </Box>
      </Box>
    </Flex>
  );
}
