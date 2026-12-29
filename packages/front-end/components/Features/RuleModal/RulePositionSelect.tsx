import { Fragment } from "react";
import { Box, Flex } from "@radix-ui/themes";
import RulePositionIcon, {
  RulePosition,
} from "@/components/Features/RulePositionIcon";
import SelectField from "@/components/Forms/SelectField";
import Text from "@/ui/Text";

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
