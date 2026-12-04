import { ReactElement } from "react";
import { Box } from "@radix-ui/themes";
import Heading from "@/ui/Heading";
import { useUser } from "@/services/UserContext";
import { greeting } from "./greeting";
import styles from "./Home.module.scss";

export default function HomePage(): ReactElement {
  const { name } = useUser();
  return (
    <Box className={styles.grid}>
      <Box className={styles.full}>
        <Heading as="h1" size="xl">
          {greeting(new Date().getHours(), name ?? "")}
        </Heading>
      </Box>
    </Box>
  );
}
