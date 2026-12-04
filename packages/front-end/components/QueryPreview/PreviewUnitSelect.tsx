import { Select, SelectItem } from "@/ui/Select";
import { getPreviewUnitLabel } from "@/components/QueryPreview/previewUtils";
import styles from "./PreviewUnitSelect.module.scss";

type UnitLabelFactTable = Parameters<typeof getPreviewUnitLabel>[1];

// Picks the identifier a preview counts by. Options show the unit's display
// name and, when it differs, its column; the trigger shows the name only.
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
  return (
    <Select
      size="md"
      label={label}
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
  );
}
