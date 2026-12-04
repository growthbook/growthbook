import { ReactNode } from "react";
import { Flex } from "@radix-ui/themes";
import { PiChartBar } from "react-icons/pi";
import EmptyStateMessage from "@/components/EmptyStateMessage";
import Text from "@/ui/Text";
import styles from "./PreviewEmptyState.module.scss";

// Relative heights of the placeholder bars, as a percent of the tallest.
const PLACEHOLDER_BARS = [62, 68, 54, 75, 83, 46, 100];

// Shown in place of a preview chart: placeholder bars before the first run,
// or a message when there is nothing to chart.
export default function PreviewEmptyState({
  title = "",
  description,
  icon = <PiChartBar size={20} />,
  placeholder = true,
}: {
  title?: string;
  description: ReactNode;
  icon?: ReactNode;
  placeholder?: boolean;
}) {
  return (
    <Flex
      direction="column"
      align="center"
      gap="4"
      py={placeholder ? "0" : "6"}
    >
      {placeholder ? (
        <div className={styles.placeholder}>
          <div className={styles.placeholderBars} aria-hidden="true">
            {PLACEHOLDER_BARS.map((height, i) => (
              <span key={i} style={{ height: `${height}%` }} />
            ))}
          </div>
          {/* The bars say what will appear; the line over them says how. */}
          <div className={styles.placeholderMessage}>
            <Text color="text-mid" align="center">
              {description}
            </Text>
          </div>
        </div>
      ) : (
        <EmptyStateMessage
          icon={icon}
          title={title}
          description={description}
        />
      )}
    </Flex>
  );
}
