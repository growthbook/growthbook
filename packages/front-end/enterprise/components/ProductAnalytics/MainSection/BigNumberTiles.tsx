import { Box, Flex, Grid, VisuallyHidden } from "@radix-ui/themes";
import type { CSSProperties } from "react";
import { PiArrowDown, PiArrowUp } from "react-icons/pi";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";
import type { BigNumberDelta } from "@/enterprise/components/ProductAnalytics/comparison-chart";
import { BIG_NUMBER_TILES_MAX_COLUMNS } from "@/enterprise/components/ProductAnalytics/util";
import styles from "./BigNumberTiles.module.scss";

/** `value` is null when the metric has no value for the period. */
export type BigNumberTile = {
  label: string;
  value: string | null;
  delta: BigNumberDelta;
};

function BigNumberDeltaLine({
  delta,
  comparisonText,
}: {
  delta: BigNumberDelta;
  comparisonText: { short: string; long: string };
}) {
  switch (delta.state) {
    case "off":
      return null;
    case "unavailable":
      return (
        <Box>
          <Box aria-hidden>
            <Text size="sm" color="text-low">
              —
            </Text>
          </Box>
          <VisuallyHidden>No comparison available</VisuallyHidden>
        </Box>
      );
    case "flat":
    case "changed": {
      const changed = delta.state === "changed";
      const direction = changed ? delta.direction : null;
      return (
        <Flex
          align="center"
          gap="1"
          className={changed ? styles[delta.tone] : styles.flat}
        >
          <Flex align="center" gap="1" wrap="wrap" aria-hidden>
            {direction === "up" && <PiArrowUp />}
            {direction === "down" && <PiArrowDown />}
            <Text size="sm" weight="medium">
              {delta.text}
            </Text>
            <Text size="sm" color="text-low">
              {comparisonText.short}
            </Text>
          </Flex>
          <VisuallyHidden>
            {direction === "up" ? "Up " : direction === "down" ? "Down " : ""}
            {delta.text} {comparisonText.long}
            {changed
              ? delta.tone === "good"
                ? ", favorable"
                : ", unfavorable"
              : ""}
          </VisuallyHidden>
        </Flex>
      );
    }
  }
}

export default function BigNumberTiles({
  tiles,
  comparisonText,
}: {
  tiles: BigNumberTile[];
  comparisonText: { short: string; long: string };
}) {
  return (
    <Grid
      className={styles.grid}
      style={
        {
          "--tile-cols": Math.min(tiles.length, BIG_NUMBER_TILES_MAX_COLUMNS),
        } as CSSProperties
      }
    >
      {tiles.map((tile, i) => (
        <Flex key={i} direction="column" gap="1" p="3" className={styles.tile}>
          <TruncatedText
            text={tile.label}
            maxLines={2}
            size="md"
            color="text-mid"
          />
          <Box className={styles.value}>
            {tile.value === null ? (
              <>
                <Box aria-hidden>
                  <Text size="inherit" weight="semibold" color="text-high">
                    —
                  </Text>
                </Box>
                <VisuallyHidden>No data</VisuallyHidden>
              </>
            ) : (
              <Text size="inherit" weight="semibold" color="text-high">
                {tile.value}
              </Text>
            )}
          </Box>
          <BigNumberDeltaLine
            delta={tile.delta}
            comparisonText={comparisonText}
          />
        </Flex>
      ))}
    </Grid>
  );
}
