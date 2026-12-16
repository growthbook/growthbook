import { PiClockFill } from "react-icons/pi";
import { Box, Flex } from "@radix-ui/themes";
import { ReactNode } from "react";
import Text from "@/ui/Text";
import styles from "./NoticeBanner.module.scss";

// Shared status banner for the publish flow (divergence/rebase/conflict notices
// and the scheduled-publish card) so they all read identically.
export default function NoticeBanner({
  icon,
  iconColor,
  title,
  body,
  footer,
  action,
  todo = false,
  compact = false,
}: {
  icon: ReactNode;
  // Radix color scale name (e.g. "red", "amber", "violet").
  iconColor: string;
  title: ReactNode;
  body?: ReactNode;
  // Rendered below the body, unwrapped, for self-styled content (e.g. HelperText).
  footer?: ReactNode;
  action?: ReactNode;
  // A row of the publish checklist, with its own icon kept.
  todo?: boolean;
  // Unframed, set like a checkbox and its label.
  compact?: boolean;
}) {
  if (todo) {
    // A green row is something already done rather than still owed.
    const met = iconColor === "green";
    return (
      <Flex
        gap="3"
        align="start"
        className={styles.todo}
        data-publish-todo=""
        data-met={met ? "1" : "0"}
      >
        <Flex
          align="center"
          justify="center"
          flexShrink="0"
          style={{
            width: 28,
            height: 28,
            position: "relative",
            borderRadius: "50%",
            background: `var(--${iconColor}-a3)`,
            color: `var(--${iconColor}-11)`,
            fontSize: 18,
          }}
        >
          {icon}
          {!met && (
            <PiClockFill className={styles.unmet} aria-label="Pending" />
          )}
        </Flex>
        <Box flexGrow="1" minWidth="0">
          {/* As tall as the icon, so the title sits level with it. */}
          <Flex align="center" minHeight="28px">
            <Text as="div" size="md" weight="semibold" color="text-high">
              {met ? (
                <span style={{ color: "var(--green-11)" }}>{title}</span>
              ) : (
                title
              )}
            </Text>
          </Flex>
          {body && (
            <Text as="div" size="sm" color="text-low">
              {body}
            </Text>
          )}
          {footer}
        </Box>
        {action && (
          // Centred on the title's line, as tall as the icon.
          <Flex flexShrink="0" align="center" minHeight="28px">
            {action}
          </Flex>
        )}
      </Flex>
    );
  }
  if (compact) {
    return (
      <Box mb="5">
        {/* Icon and action centre on the title's 20px line. */}
        <Flex gap="2" align="start">
          <Flex
            flexShrink="0"
            align="center"
            height="20px"
            style={{ color: `var(--${iconColor}-11)`, fontSize: 16 }}
          >
            {icon}
          </Flex>
          <Box flexGrow="1" minWidth="0">
            <Text as="div" size="md" weight="semibold">
              {title}
            </Text>
          </Box>
          {action && (
            <Flex flexShrink="0" align="center" height="20px">
              {action}
            </Flex>
          )}
        </Flex>
        {/* Under the title, clear of the icon. */}
        <Box pl="5">
          {body && (
            <Text as="div" size="md" color="text-low">
              {body}
            </Text>
          )}
          {footer}
        </Box>
      </Box>
    );
  }
  return (
    <Flex
      gap="3"
      align="start"
      wrap="wrap"
      p="3"
      mb="3"
      style={{
        background: "var(--color-panel-solid)",
        border: "1px solid var(--gray-a6)",
        borderRadius: "var(--radius-3)",
      }}
    >
      <Flex
        align="center"
        justify="center"
        flexShrink="0"
        style={{
          width: 28,
          height: 28,
          borderRadius: "50%",
          background: `var(--${iconColor}-a3)`,
          color: `var(--${iconColor}-11)`,
          fontSize: 15,
        }}
      >
        {icon}
      </Flex>
      <Box flexGrow="1" style={{ minWidth: 0, flexBasis: 180 }}>
        <Text as="div" size="md" weight="semibold">
          {title}
        </Text>
        {body && (
          <Text as="div" size="sm" color="text-low">
            {body}
          </Text>
        )}
        {footer}
      </Box>
      {action && <Box ml="auto">{action}</Box>}
    </Flex>
  );
}
