import { useId } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { Select, SelectItem } from "@/ui/Select";
import Text from "@/ui/Text";
import { getPreviewUnitLabel } from "@/components/QueryPreview/previewUtils";
import styles from "./PreviewUnitSelect.module.scss";

type UnitLabelFactTable = Parameters<typeof getPreviewUnitLabel>[1];

// Picks the identifier a preview counts by, labelled to its left. Options show
// the unit's display name and, when it differs, its column; the trigger shows
// the name only.
export default function PreviewUnitSelect({
  units,
  value,
  setValue,
  factTable,
  label = "Unit",
}: {
  units: string[];
  value: string | null;
  setValue: (unit: string) => void;
  /** Resolves display names and columns for the units. */
  factTable: UnitLabelFactTable;
  label?: string;
}) {
  const id = useId();
  return (
    // A label column wide enough for "Denominator unit", so stacked selects line up.
    <Flex align="center" gap="3">
      <Box flexShrink="0" width="120px">
        <Text
          as="label"
          htmlFor={id}
          size="sm"
          weight="medium"
          color="text-high"
        >
          {label}
        </Text>
      </Box>
      <Box flexGrow="1" minWidth="0">
        <Select
          id={id}
          size="sm"
          triggerClassName={styles.trigger}
          value={value ?? ""}
          setValue={setValue}
        >
          {units.map((id) => {
            const { label, column } = getPreviewUnitLabel(id, factTable);
            return (
              <SelectItem key={id} value={id} textValue={label}>
                <span className={styles.option}>
                  <span>{label}</span>
                  {column !== label ? (
                    <span className={styles.descriptor}>{column}</span>
                  ) : null}
                </span>
              </SelectItem>
            );
          })}
        </Select>
      </Box>
    </Flex>
  );
}
