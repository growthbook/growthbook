import { ReactElement } from "react";
import { Grid } from "@radix-ui/themes";
import Frame from "@/ui/Frame";
import Link from "@/ui/Link";
import { QUICK_LINKS } from "./content";
import styles from "./Home.module.scss";

export default function QuickLinks(): ReactElement {
  return (
    <Frame px="0" py="0" mb="0" asChild>
      <nav aria-label="Quick links">
        <Grid columns="2" gapX="4" gapY="2" p="3" asChild>
          <ul className={styles.quickLinks}>
            {QUICK_LINKS.map(({ label, href, Icon }) => (
              <li key={label}>
                <Link href={href} external>
                  <Icon aria-hidden className={styles.quickLinkIcon} />
                  {label}
                </Link>
              </li>
            ))}
          </ul>
        </Grid>
      </nav>
    </Frame>
  );
}
