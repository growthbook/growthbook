import { ReactNode } from "react";
import { Popover } from "./Popover";
import styles from "./MentionChip.module.scss";

// An @mention, the same in the editor and in rendered text. A card, when
// given, opens on hover.
export default function MentionChip({
  children,
  card,
}: {
  children: ReactNode;
  card?: ReactNode;
}) {
  const chip = <span className={styles.chip}>{children}</span>;
  if (!card) return chip;
  return (
    <Popover
      openOnHover
      hoverDelay={350}
      anchorOnly
      side="top"
      align="start"
      sideOffset={4}
      trigger={chip}
      content={card}
      contentStyle={{ maxWidth: 300, padding: 12 }}
    />
  );
}
