import { Fragment } from "react";
import { Box, Flex } from "@radix-ui/themes";
import SelectField from "@/components/Forms/SelectField";
import { GBPosition, Position } from "@/components/Icons";
import Text from "@/ui/Text";
import styles from "./RulePositionSelect.module.scss";

const ICONS = {
  "before-original": "before",
  "after-original": "after",
  "after-card": "between",
  first: "first",
  last: "last",
} as const satisfies Record<string, Position>;

export type RulePosition = keyof typeof ICONS;

export type RulePositionOption = { value: RulePosition; label: string };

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
      <GBPosition
        position={ICONS[value as RulePosition]}
        className={styles.icon}
      />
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
          className={styles.widthHolder}
        >
          {options.map((o) => (
            <Fragment key={o.value}>{renderOption(o)}</Fragment>
          ))}
        </Box>
      </Box>
    </Flex>
  );
}
