import { ReactElement } from "react";
import { Box } from "@radix-ui/themes";
import Heading from "@/ui/Heading";
import { useUser } from "@/services/UserContext";
import { useDefinitions } from "@/services/DefinitionsContext";
import { greeting } from "./greeting";
import JumpBackIn from "./JumpBackIn";
import NeedsAttention from "./NeedsAttention";
import styles from "./Home.module.scss";

export default function HomePage(): ReactElement {
  const { name } = useUser();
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
    </Box>
  );
}
