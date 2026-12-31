import { ReactNode } from "react";
import { Flex, FlexProps } from "@radix-ui/themes";
import Heading, { HeadingProps } from "@/ui/Heading";
import styles from "./ListPageTitle.module.scss";

// For a page whose name the header also shows, which on a phone is the only place.
export default function ListPageTitle({
  beside,
  actions,
  mt,
  mb,
  ...heading
}: Omit<HeadingProps, "as" | "mt" | "mb"> & {
  beside?: ReactNode;
  actions?: ReactNode;
  mt?: FlexProps["mt"];
  mb?: FlexProps["mb"];
}) {
  return (
    <Flex
      align="center"
      justify="between"
      gap="3"
      mt={mt}
      mb={mb}
      className={styles.row}
    >
      <Flex align="center" gap="3" className={styles.title}>
        <Heading as="h1" {...heading} />
        {beside}
      </Flex>
      {actions}
    </Flex>
  );
}
