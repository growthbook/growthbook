import { ReactNode } from "react";
import { Box, Flex, Separator } from "@radix-ui/themes";
import { PiDivideBold } from "react-icons/pi";
import clsx from "clsx";
import Text from "@/ui/Text";
import Heading from "@/ui/Heading";
import styles from "./cardLayout.module.scss";

// Every row's control is as wide, so the rows line up; a pair, or a small
// field beside other text, takes half of it.
export const FIELD_WIDTH = "240px";
export const HALF_WIDTH = `calc((${FIELD_WIDTH} - var(--space-3)) / 2)`;

// A part of the card under its own heading, as the experiment overview
// splits its card; `divided` rules it off from the part above.
export function CardPart({
  title,
  actions,
  divided = false,
  children,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  divided?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      {divided ? <Separator size="4" my="2" /> : null}
      <Box pt={divided ? "4" : "1"} pb="2">
        {title || actions ? (
          <Flex align="center" justify="between" gap="3" mb="1">
            <Heading color="text-high" as="h4" size="sm" mb="0">
              {title}
            </Heading>
            {actions}
          </Flex>
        ) : null}
        {children}
      </Box>
    </>
  );
}

// Joins the parts of a metric (ratio sides, funnel steps, compound
// components) with what relates them, such as ÷.
export function PartDivider({
  label,
  iconOnly = false,
  children,
}: {
  label: string;
  iconOnly?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={clsx(styles.partDivider, iconOnly && styles.iconOnly)}
      role="separator"
      aria-label={label}
    >
      <span aria-hidden="true">{children}</span>
    </div>
  );
}

export const PART_ICON_SIZE = 18;

export function RatioDivider() {
  return (
    <PartDivider label="divided by">
      <PiDivideBold size={PART_ICON_SIZE} />
    </PartDivider>
  );
}

export function Muted({ children }: { children: ReactNode }) {
  return <Text color="text-mid">{children}</Text>;
}
