import { ReactNode, useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { Box, BoxProps, Flex } from "@radix-ui/themes";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import styles from "./SectionFrame.module.scss";

/**
 * A page section in a card, under a header: its title and actions, then any
 * tabs, over a rule across the card.
 */
export default function SectionFrame({
  title,
  titleAddon,
  description,
  actions,
  tabs,
  stickyTop,
  footnote,
  className,
  bareOnPhone = false,
  flushOnPhone = false,
  collapsed = false,
  compact = false,
  children,
  mt,
  mb,
}: {
  title: ReactNode;
  // Beside the title, before the actions on the right.
  titleAddon?: ReactNode;
  // One line under the title, in the header, so it stays with it when pinned.
  description?: ReactNode;
  actions?: ReactNode;
  // Their underline meets the header's rule.
  tabs?: ReactNode;
  // The header sticks this far below the window's top while the card scrolls.
  stickyTop?: number;
  // A small note at the card's foot, right-aligned under its content.
  footnote?: ReactNode;
  className?: string;
  // On a phone, no card: its content takes the page's width.
  bareOnPhone?: boolean;
  // On a phone, the card spans the window, with no sides of its own.
  flushOnPhone?: boolean;
  // Header only: no rule under it and no body.
  collapsed?: boolean;
  // Smaller title and less padding, for a short block of settings.
  compact?: boolean;
  children: ReactNode;
} & Pick<BoxProps, "mt" | "mb">) {
  const sticky = stickyTop !== undefined;
  const sentinel = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const el = sentinel.current;
    if (stickyTop === undefined || !el) return;
    const observer = new IntersectionObserver(
      ([entry]) =>
        setStuck(
          !entry.isIntersecting && entry.boundingClientRect.top < stickyTop,
        ),
      { rootMargin: `-${stickyTop}px 0px 0px 0px` },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [stickyTop]);

  return (
    <Frame
      px="0"
      py="0"
      mt={mt}
      mb={mb}
      flushOnPhone={flushOnPhone}
      className={clsx(className, bareOnPhone && styles.bare)}
    >
      {sticky ? <div ref={sentinel} aria-hidden /> : null}
      <Box
        className={clsx(sticky && styles.stickyHead)}
        style={{
          // Its rule stays when stuck, as the page's tabs keep theirs.
          boxShadow: collapsed ? undefined : "inset 0 -1px 0 0 var(--gray-a5)",
          ...(sticky && {
            position: "sticky",
            top: stickyTop,
            zIndex: 10,
            // Square once stuck, a bar across the top.
            borderTopLeftRadius: stuck ? 0 : "inherit",
            borderTopRightRadius: stuck ? 0 : "inherit",
          }),
        }}
      >
        <Flex
          align="center"
          justify="between"
          wrap="wrap"
          gapX="4"
          gapY="2"
          px={compact ? "4" : "5"}
          className={styles.pad}
          // Over tabs, roomier on top and tighter below, where the tabs bring
          // their own height.
          pt={tabs ? "3" : compact ? "1" : "2"}
          pb={tabs ? "1" : compact ? "1" : "2"}
        >
          {/* As tall as an action button, so headers match whatever they hold
              and don't grow when a late addon (a sparkline) arrives. */}
          <Flex
            align="center"
            gapX="2"
            gapY="1"
            wrap="wrap"
            minWidth="0"
            minHeight="32px"
          >
            <Heading as="h4" size={compact ? "sm" : "md"} mb="0">
              {title}
            </Heading>
            {titleAddon}
          </Flex>
          {actions ? (
            <Flex
              align="center"
              justify="end"
              gap="3"
              wrap="wrap"
              minWidth="0"
              ml="auto"
            >
              {actions}
            </Flex>
          ) : null}
        </Flex>
        {description ? (
          <Box px="5" pb={tabs ? "1" : "3"} className={styles.pad}>
            <Text as="p" color="text-low" mb="0">
              {description}
            </Text>
          </Box>
        ) : null}
        {tabs ? (
          <Box px="5" className={styles.pad}>
            {tabs}
          </Box>
        ) : null}
      </Box>
      {collapsed ? null : (
        <Box
          px={compact ? "4" : "5"}
          pt={compact ? "2" : "4"}
          pb={footnote ? "0" : compact ? "2" : "4"}
          className={styles.pad}
        >
          {children}
        </Box>
      )}
      {footnote ? (
        <Box px="5" pt="3" pb="3" className={styles.pad}>
          <Text as="p" size="sm" color="text-low" align="right" mb="0">
            {footnote}
          </Text>
        </Box>
      ) : null}
    </Frame>
  );
}
