import { PiClockFill } from "react-icons/pi";
import { Box, Flex } from "@radix-ui/themes";
import { ReactNode } from "react";
import Text from "@/ui/Text";
import styles from "./NoticeBanner.module.scss";

// The tinted circle that leads a notice or a check.
export function NoticeIcon({
  color,
  fontSize = 18,
  children,
}: {
  // Radix color scale name.
  color: string;
  fontSize?: number;
  children: ReactNode;
}) {
  return (
    <Flex
      align="center"
      justify="center"
      flexShrink="0"
      position="relative"
      style={{
        width: 28,
        height: 28,
        borderRadius: "50%",
        background: `var(--${color}-a3)`,
        color: `var(--${color}-11)`,
        fontSize,
      }}
    >
      {children}
    </Flex>
  );
}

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
      <div
        className={styles.todo}
        data-publish-todo=""
        data-met={met ? "1" : "0"}
      >
        <div className={styles.todoGrid}>
          <NoticeIcon color={iconColor}>
            {icon}
            {!met && (
              <PiClockFill className={styles.unmet} aria-label="Pending" />
            )}
          </NoticeIcon>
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
            <Flex align="center" minHeight="28px" className={styles.todoAction}>
              {action}
            </Flex>
          )}
        </div>
      </div>
    );
  }
  if (compact) {
    return (
      <Box mb="5" className={styles.compactFrame}>
        <div className={styles.compact}>
          <Flex
            align="center"
            height="20px"
            style={{ color: `var(--${iconColor}-11)`, fontSize: 16 }}
          >
            {icon}
          </Flex>
          <Text as="div" size="md" weight="semibold">
            {title}
          </Text>
          <div className={styles.compactBody}>
            {body && (
              <Text as="div" size="md" color="text-low">
                {body}
              </Text>
            )}
          </div>
          {footer && <div className={styles.compactFooter}>{footer}</div>}
          {action && <div className={styles.compactAction}>{action}</div>}
        </div>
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
      <NoticeIcon color={iconColor} fontSize={15}>
        {icon}
      </NoticeIcon>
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
