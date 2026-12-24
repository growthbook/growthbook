import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import styles from "./ExperimentQuality.module.scss";

// Marks a Project's setting that differs from the organization default
export function ChangedDot() {
  return (
    <Tooltip content="Changed from the organization default">
      <span
        role="img"
        tabIndex={0}
        aria-label="Changed from the organization default"
        className={styles.changedDot}
      />
    </Tooltip>
  );
}

// The organization default's value, next to a Project's changed setting
export function DefaultHint({ value }: { value: string }) {
  return (
    <Text size="sm" color="text-low">
      Default: {value}
    </Text>
  );
}
