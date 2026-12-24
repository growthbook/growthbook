import { ReactNode, useEffect, useState } from "react";
import { Flex } from "@radix-ui/themes";
import clsx from "clsx";
import { PageBleed } from "@/components/Layout/PageFrame";
import useMediaQuery from "@/hooks/useMediaQuery";
import Text from "@/ui/Text";
import { PHONE_QUERY } from "@/components/Layout/constants";
import styles from "./RevisionStatusBarView.module.scss";

// Room for a normal-sized button with even padding. A message that wraps
// grows it.
const REVISION_STATUS_BAR_HEIGHT_PX = 48;

// Its message wraps, so what sticks beneath it reads its real height; none
// where it doesn't pin.
export function useRevisionStatusBarHeight(): [
  (el: HTMLDivElement | null) => void,
  number,
] {
  // On a phone the bar scrolls with the page instead of pinning under the
  // tabs, as .details-status-bar does in global.scss.
  const unpinned = useMediaQuery(PHONE_QUERY);
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [height, setHeight] = useState(REVISION_STATUS_BAR_HEIGHT_PX);
  useEffect(() => {
    if (!el) return;
    const observer = new ResizeObserver(([entry]) =>
      setHeight(entry.borderBoxSize[0].blockSize),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return [setEl, unpinned ? 0 : height];
}

/**
 * The viewed revision's state, fixed under the page's tabs: what it is, what
 * SDKs serve meanwhile, and what to do next.
 */
export default function RevisionStatusBarView({
  draft,
  icon,
  label,
  badge,
  message,
  actions,
  error = null,
  flush = false,
}: {
  // Drafts are tinted amber, anything else gray.
  draft: boolean;
  icon: ReactNode;
  // Live needs no label: the message says what's pending.
  label: string | null;
  // Where the draft is in review, beside what it is.
  badge?: ReactNode;
  message: ReactNode;
  actions?: ReactNode;
  // Why an action failed, on a row of its own under them.
  error?: ReactNode;
  // On the page content's edges, for a page without cards to line up with.
  flush?: boolean;
}) {
  const tint = draft ? "amber" : "gray";
  // With nothing to label, the icon leads the message rather than sitting on
  // a row of its own when the message wraps under it.
  const bareIcon = !label && !badge;
  return (
    <PageBleed
      className={styles.bar}
      style={{
        // Opaque, since it pins over the page on its own.
        background: `linear-gradient(var(--${tint}-a3), var(--${tint}-a3)), var(--color-panel-solid)`,
        // The tab row's underline, above it.
        boxShadow: "inset 0 1px 0 0 var(--gray-a5)",
      }}
    >
      <div
        className={clsx(
          styles.row,
          flush && styles.flush,
          bareIcon && styles.bareIcon,
          error && styles.withError,
        )}
        style={{
          paddingBlock: "var(--space-2)",
          minHeight: REVISION_STATUS_BAR_HEIGHT_PX,
        }}
      >
        {bareIcon ? null : (
          <Flex className={styles.status} align="center" gap="3">
            <Flex
              align="center"
              gap="1"
              flexShrink="0"
              style={{ color: `var(--${tint}-11)` }}
            >
              {icon}
              {label ? <Text weight="semibold">{label}</Text> : null}
            </Flex>
            {badge ? (
              <Flex flexShrink="0" className={styles.badge}>
                {badge}
              </Flex>
            ) : null}
          </Flex>
        )}
        <Flex className={styles.message} align="center" gap="3">
          {bareIcon ? (
            <Flex flexShrink="0" style={{ color: `var(--${tint}-11)` }}>
              {icon}
            </Flex>
          ) : null}
          <Text color="text-mid">{message}</Text>
        </Flex>
        {actions ? (
          <Flex
            className={clsx(styles.actions, "phone-full-width-buttons")}
            align="center"
            gap="4"
            wrap="wrap"
          >
            {actions}
          </Flex>
        ) : null}
        {error ? <div className={styles.error}>{error}</div> : null}
      </div>
    </PageBleed>
  );
}
