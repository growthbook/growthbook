import { ReactNode, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiCaretDownFill } from "react-icons/pi";
import { formatDimensionValueForDisplay } from "shared/experiments";
import Checkbox from "@/ui/Checkbox";
import Text from "@/ui/Text";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuGroup,
  DropdownMenuLabel,
} from "@/ui/DropdownMenu";
import TruncatedText from "@/ui/TruncatedText";
import styles from "./ResultsTable.module.scss";

export interface DimensionValueChooserColumnLabelProps {
  label: ReactNode;
  values: string[];
  // The values shown; none means all of them.
  valuesFilter: string[];
  setValuesFilter?: (valuesFilter: string[]) => void;
}

export default function DimensionValueChooserColumnLabel({
  label,
  values,
  valuesFilter,
  setValuesFilter,
}: DimensionValueChooserColumnLabelProps) {
  const [dropdownOpen, setDropdownOpen] = useState(false);

  if (!setValuesFilter || values.length <= 1) {
    return <>{label}</>;
  }

  const allSelected = valuesFilter.length === 0;
  const shownValues = allSelected ? values : valuesFilter;

  const handleToggleValue = (value: string) => {
    const shown = shownValues.includes(value)
      ? shownValues.filter((v) => v !== value)
      : [...shownValues, value];
    // Hiding the last one, or showing them all, is no filter.
    setValuesFilter(
      shown.length === 0 || shown.length === values.length
        ? []
        : values.filter((v) => shown.includes(v)),
    );
  };

  const checkboxCell = (checkbox: ReactNode) => (
    <Flex
      align="center"
      width="20px"
      onClick={(e) => {
        // Prevent the dropdown from closing
        e.stopPropagation();
      }}
    >
      {checkbox}
    </Flex>
  );

  return (
    <DropdownMenu
      trigger={
        <Flex align="center" className={styles.dimensionChooserTrigger}>
          <Box minWidth="0">{label}</Box>
          <PiCaretDownFill size={12} />
        </Flex>
      }
      open={dropdownOpen}
      onOpenChange={setDropdownOpen}
      menuPlacement="start"
      variant="soft"
    >
      <DropdownMenuGroup>
        <DropdownMenuLabel
          textSize="sm"
          textStyle={{ textTransform: "uppercase", fontWeight: 600 }}
        >
          Show values
        </DropdownMenuLabel>
        <DropdownMenuItem
          className="multiline-item"
          onClick={() => {
            setValuesFilter([]);
            setDropdownOpen(false);
          }}
        >
          <Flex align="center" gap="2" width="100%">
            {checkboxCell(
              <Checkbox
                value={allSelected}
                setValue={() => setValuesFilter([])}
                aria-label="Select all dimension values"
                size="sm"
                disabled={allSelected}
              />,
            )}
            <Text>Select all</Text>
          </Flex>
        </DropdownMenuItem>
        {values.map((value) => (
          <DropdownMenuItem
            key={value}
            className="multiline-item"
            onClick={() => {
              setValuesFilter([value]);
              setDropdownOpen(false);
            }}
          >
            <Flex align="center" gap="2" width="100%">
              {checkboxCell(
                <Checkbox
                  value={shownValues.includes(value)}
                  setValue={() => handleToggleValue(value)}
                  aria-label={`Show ${formatDimensionValueForDisplay(value)}`}
                  size="sm"
                />,
              )}
              <Box maxWidth="200px" flexGrow="1" flexBasis="0%" minWidth="0">
                <TruncatedText text={formatDimensionValueForDisplay(value)} />
              </Box>
            </Flex>
          </DropdownMenuItem>
        ))}
      </DropdownMenuGroup>
    </DropdownMenu>
  );
}
