import { ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import clsx from "clsx";
import Checkbox from "@/ui/Checkbox";
import Collapse from "@/ui/Collapse";
import styles from "./PublishCard.module.scss";

// The publish options with their button: centred beside them at the right edge,
// or under them all and full width where there's no room.
export default function PublishControls({
  options,
  children,
}: {
  options: ReactNode;
  // The button, with `publishStyles.action`.
  children: ReactNode;
}) {
  return (
    <Box className={styles.frame}>
      <Box className={styles.controls}>
        <Flex direction="column" gap="4" className={styles.options}>
          {options}
        </Flex>
        {children}
      </Box>
    </Box>
  );
}

// An option that comes and goes as another is set; never the first.
export function PublishOption({
  open,
  children,
}: {
  open: boolean;
  children: ReactNode;
}) {
  return (
    <Box className={clsx(styles.option, !open && styles.shut)}>
      <Collapse open={open}>{children}</Collapse>
    </Box>
  );
}

export function AdminCheckbox({
  label,
  value,
  setValue,
}: {
  label: string;
  value: boolean;
  setValue: (value: boolean) => void;
}) {
  return (
    <Checkbox
      label={<span style={{ color: "var(--red-11)" }}>{label}</span>}
      weight="regular"
      value={value}
      setValue={(v) => setValue(!!v)}
    />
  );
}
