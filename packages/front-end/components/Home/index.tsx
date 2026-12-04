import { ReactElement } from "react";
import { Box, Flex } from "@radix-ui/themes";
import Heading from "@/ui/Heading";
import { useUser } from "@/services/UserContext";
import { useDefinitions } from "@/services/DefinitionsContext";
import { greeting } from "./greeting";
import HomeDashboard from "./HomeDashboard";
import JumpBackIn from "./JumpBackIn";
import NeedsAttention from "./NeedsAttention";
import QuickLinks from "./QuickLinks";
import WhatsNew from "./WhatsNew";
import styles from "./Home.module.scss";

export default function HomePage(): ReactElement {
  const { name, hasCommercialFeature } = useUser();
  const { project } = useDefinitions();
  return (
    <Box className={styles.grid}>
      <Box className={styles.full}>
        <Heading as="h1" size="xl">
          {greeting(new Date().getHours(), name ?? "")}
        </Heading>
      </Box>
      {/* Keyed so a Project switch resets the card's page. */}
      <NeedsAttention key={project} />
      <JumpBackIn />
      <Flex direction="column" gap="4" minWidth="0">
        <WhatsNew />
        <QuickLinks />
      </Flex>
      {/* The one commercial check: without it Home never fetches /dashboards.
          Keyed so a Project switch re-reads that Project's Dashboard Pick. */}
      {hasCommercialFeature("product-analytics-dashboards") ? (
        <HomeDashboard key={project} />
      ) : null}
    </Box>
  );
}
