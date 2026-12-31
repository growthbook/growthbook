import { ReactNode } from "react";
import { Popover } from "./Popover";
import styles from "./MentionChip.module.scss";

export default function MentionChip({
  children,
  card,
  hoverOnly = false,
}: {
  children: ReactNode;
  card?: ReactNode;
  // In an editor, a focusable chip would take the caret.
  hoverOnly?: boolean;
}) {
  const chip = <span className={styles.chip}>{children}</span>;
  if (!card) return chip;
  return (
    <Popover
      openOnHover
      hoverDelay={350}
      anchorOnly={hoverOnly}
      side="top"
      align="start"
      sideOffset={4}
      trigger={
        hoverOnly ? (
          chip
        ) : (
          <button type="button" className={styles.chip}>
            {children}
          </button>
        )
      }
      content={card}
      contentStyle={{ maxWidth: 300, padding: 12 }}
    />
  );
}
