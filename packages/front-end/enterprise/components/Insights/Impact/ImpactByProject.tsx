import { Box, Flex } from "@radix-ui/themes";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";
import styles from "./Impact.module.scss";

export type ProjectImpact = {
  id: string;
  name: string;
  value: number;
  filteredOut: boolean;
};

export default function ImpactByProject({
  projects,
  formatAnnual,
}: {
  projects: ProjectImpact[];
  formatAnnual: (v: number) => string;
}) {
  const max = Math.max(...projects.map((p) => Math.abs(p.value)), 0);
  return (
    <Frame mb="0" py="4" px="4">
      <Heading as="h3" size="sm" mb="3">
        Impact by Project
      </Heading>
      {projects.length === 0 ? (
        <Text color="text-mid">No Project has a won or lost experiment.</Text>
      ) : (
        <Flex direction="column" gap="3">
          {projects.map((p) => (
            <Box key={p.id}>
              <Flex justify="between" gap="3" mb="1">
                <TruncatedText
                  text={p.name}
                  size="sm"
                  weight="medium"
                  color={p.filteredOut ? "text-low" : undefined}
                />
                <Text
                  size="sm"
                  weight={p.filteredOut ? "regular" : "semibold"}
                  color={p.filteredOut ? "text-low" : undefined}
                  whiteSpace="nowrap"
                >
                  {p.filteredOut ? "Filtered out" : formatAnnual(p.value)}
                </Text>
              </Flex>
              <Box className={styles.projectTrack}>
                {!p.filteredOut && max > 0 && (
                  <Box
                    className={styles.projectBar}
                    style={{
                      width: `${(Math.abs(p.value) / max) * 100}%`,
                      background:
                        p.value >= 0 ? "var(--violet-9)" : "var(--red-9)",
                    }}
                  />
                )}
              </Box>
            </Box>
          ))}
        </Flex>
      )}
      <Text as="p" size="sm" color="text-low" mt="3" mb="0">
        Impact is summed per Project from completed experiments with a shipped
        or rolled-back decision.
      </Text>
    </Frame>
  );
}
