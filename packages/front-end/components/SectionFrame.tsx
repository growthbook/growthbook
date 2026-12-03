import { ReactNode, useEffect, useRef, useState } from "react";
import { Box, BoxProps, Flex } from "@radix-ui/themes";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import Collapse, { CollapseTrigger } from "@/ui/Collapse";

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
  children,
  mt,
  mb,
  slim = false,
  collapse,
  id,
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
  children: ReactNode;
  // A smaller title on a shorter header, for a page of many cards.
  slim?: boolean;
  // The header opens and shuts the card's body.
  collapse?: { open: boolean; onOpenChange: (open: boolean) => void };
  id?: string;
} & Pick<BoxProps, "mt" | "mb">) {
  const sticky = stickyTop !== undefined;
  const shut = !!collapse && !collapse.open;
  const heading = (
    <Heading as="h4" size={slim ? "sm" : "md"} mb="0">
      {title}
    </Heading>
  );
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

  const body = (
    <>
      <Box px="5" pt="4" pb={footnote ? "0" : "4"}>
        {children}
      </Box>
      {footnote ? (
        <Box px="5" pt="3" pb="3">
          <Text as="p" size="sm" color="text-low" align="right" mb="0">
            {footnote}
          </Text>
        </Box>
      ) : null}
    </>
  );

  return (
    <Frame id={id} px="0" py="0" mt={mt} mb={mb} className={className}>
      {sticky ? <div ref={sentinel} aria-hidden /> : null}
      <Box
        style={{
          // Its rule stays when stuck, as the page's tabs keep theirs.
          boxShadow: shut ? undefined : "inset 0 -1px 0 0 var(--gray-a5)",
          ...(sticky && {
            position: "sticky",
            top: stickyTop,
            zIndex: 10,
            background: "var(--color-panel-solid)",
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
          px="5"
          // Over tabs, roomier on top and tighter below, where the tabs bring
          // their own height.
          // Slim, a description sits close under the title, the two roomier
          // together.
          pt={tabs || (slim && description) ? "3" : "2"}
          pb={tabs ? "1" : slim && description ? "0" : "2"}
        >
          {/* As tall as an action button, so headers match whatever they hold
              and don't grow when a late addon (a sparkline) arrives. */}
          <Flex
            align="center"
            gap="2"
            minWidth="0"
            minHeight={slim ? "24px" : "32px"}
          >
            {collapse ? (
              <CollapseTrigger
                open={collapse.open}
                onOpenChange={collapse.onOpenChange}
                caret="start"
              >
                {heading}
              </CollapseTrigger>
            ) : (
              heading
            )}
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
          <Box px="5" pb={tabs ? "1" : "3"}>
            <Text as="p" color="text-low" mb="0">
              {description}
            </Text>
          </Box>
        ) : null}
        {tabs ? <Box px="5">{tabs}</Box> : null}
      </Box>
      {collapse ? <Collapse open={collapse.open}>{body}</Collapse> : body}
    </Frame>
  );
}
