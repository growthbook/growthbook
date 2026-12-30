import { PiPlusBold } from "react-icons/pi";
import Button from "@/ui/Button";
import styles from "./AddRuleBelow.module.scss";

// Goes on the element around a rule card, with the button inside it.
export const addRuleBelowAreaClass = styles.area;

// Goes last inside the card.
export function AddRuleCardEdge() {
  return <div aria-hidden className={styles.cardEdge} />;
}

export default function AddRuleBelow({
  position,
  onClick,
}: {
  // The number on the card above.
  position: number;
  onClick: (position: number) => void;
}) {
  return (
    <div className={styles.gap}>
      <Button
        variant="outline"
        opaque
        size="sm"
        className={styles.button}
        icon={<PiPlusBold />}
        aria-label={`Add rule below rule ${position}`}
        onClick={() => onClick(position)}
      >
        Add rule
      </Button>
    </div>
  );
}
