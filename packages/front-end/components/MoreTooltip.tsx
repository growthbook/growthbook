import { ReactNode } from "react";
import Tooltip from "@/ui/Tooltip";
import styles from "./MoreTooltip.module.scss";

export default function MoreTooltip({
  count,
  content,
}: {
  count: number;
  content: ReactNode;
}) {
  return (
    <Tooltip content={content}>
      <span tabIndex={0} className={styles.trigger}>
        {count} more
      </span>
    </Tooltip>
  );
}
