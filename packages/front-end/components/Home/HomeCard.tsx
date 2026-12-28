import { ReactElement, ReactNode } from "react";
import { Box, Flex, Skeleton } from "@radix-ui/themes";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import Callout from "@/ui/Callout";
import Button from "@/ui/Button";
import styles from "./Home.module.scss";

export type Loadable<T> =
  | { status: "loading" }
  | { status: "error"; retry: () => void }
  | { status: "ready"; data: T };

export default function HomeCard<T>({
  title,
  count,
  actions,
  skeletonRows,
  state,
  children,
}: {
  title: string;
  count?: number;
  /** Header controls after the title, once loaded. */
  actions?: (data: T) => ReactNode;
  skeletonRows: number;
  state: Loadable<T>;
  /** The body. Return null for a card that is only its header. */
  children: (data: T) => ReactNode;
}): ReactElement {
  const headerActions =
    state.status === "ready" && actions ? actions(state.data) : null;
  return (
    <Frame px="0" py="0" mb="0" className={styles.card}>
      <Flex
        {...(headerActions
          ? { align: "center", wrap: "wrap", gapX: "3", gapY: "2" }
          : { align: "baseline", gap: "2" })}
        className={styles.cardHeader}
      >
        <Heading as="h2" size="xs">
          {title}
        </Heading>
        {state.status === "ready" && count !== undefined ? (
          <Text size="sm" color="text-mid" mono>
            {count}
          </Text>
        ) : null}
        {headerActions}
      </Flex>
      {state.status === "loading" ? (
        <Box aria-busy="true">
          {Array.from({ length: skeletonRows }, (_, i) => (
            <Box key={i} className={styles.row}>
              <Skeleton height="16px" width="100%" />
            </Box>
          ))}
        </Box>
      ) : state.status === "error" ? (
        <Box p="3">
          <Callout
            status="error"
            contentAlign="center"
            action={
              <Button size="sm" variant="outline" onClick={state.retry}>
                Try again
              </Button>
            }
          >
            Couldn&apos;t load {title}.
          </Callout>
        </Box>
      ) : (
        children(state.data)
      )}
    </Frame>
  );
}
