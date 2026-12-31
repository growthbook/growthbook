import type { ReactNode } from "react";
import Heading from "@/ui/Heading";
import styles from "./ActivityPanel.module.scss";

export const activityRow = styles.row;
export const activityTime = styles.time;

export function ActivityPanelHeader({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className={styles.header}>
      <Heading as="h2" size="xs" weight="semibold">
        {title}
      </Heading>
      {children}
    </div>
  );
}
