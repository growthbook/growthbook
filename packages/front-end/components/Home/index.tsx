import { ReactElement } from "react";
import { Box, Flex } from "@radix-ui/themes";
import Heading from "@/ui/Heading";
import { useUser } from "@/services/UserContext";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useAuth } from "@/services/auth";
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
  const { orgId } = useAuth();
  return (
    <Box className={styles.grid}>
      <Box className={styles.full}>
        <Heading as="h1" size="xl">
          {greeting(new Date().getHours(), name ?? "")}
        </Heading>
      </Box>
      {/* Keyed so a Project switch resets the card's page. */}
      <NeedsAttention key={`needs-attention:${project}`} />
      <JumpBackIn />
      <Flex direction="column" gap="4" minWidth="0">
        <WhatsNew />
        <QuickLinks />
      </Flex>
      {/* The one commercial check: without it Home never fetches /dashboards.
          Keyed by org and Project so a switch re-reads that Dashboard Pick. */}
      {orgId && hasCommercialFeature("product-analytics-dashboards") ? (
        <HomeDashboard key={`dashboard:${orgId}:${project}`} orgId={orgId} />
      ) : null}
    </Box>
  );
}
