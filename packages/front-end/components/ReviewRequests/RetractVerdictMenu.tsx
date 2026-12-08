import { ReactNode } from "react";
import { DropdownMenu, DropdownMenuItem } from "@/ui/DropdownMenu";
import styles from "./ReviewRail.module.scss";

export function retractLabel(approved: boolean) {
  return approved ? "Retract approval" : "Retract change request";
}

// Your own verdict's icon, wherever it shows: a click offers to take it back.
export default function RetractVerdictMenu({
  approved,
  onRetract,
  children,
}: {
  approved: boolean;
  onRetract: () => Promise<void>;
  children: ReactNode;
}) {
  return (
    <DropdownMenu
      variant="soft"
      menuPlacement="start"
      trigger={
        <button
          type="button"
          className={styles.verdictTrigger}
          aria-label={approved ? "Your approval" : "Your change request"}
        >
          {children}
        </button>
      }
    >
      <DropdownMenuItem keepOpenWhileLoading onClick={onRetract}>
        {retractLabel(approved)}
      </DropdownMenuItem>
    </DropdownMenu>
  );
}
