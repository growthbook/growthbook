import { ReactNode } from "react";
import { DropdownMenu, DropdownMenuItem } from "@/ui/DropdownMenu";
import styles from "./ReviewRail.module.scss";

export function retractLabel(approved: boolean) {
  return approved ? "Retract approval" : "Retract change request";
}

// Your own verdict's icon, wherever it shows: a click offers to take it back,
// and where its thread is at hand, to edit what it says.
export default function RetractVerdictMenu({
  approved,
  onRetract,
  onEdit,
  children,
}: {
  approved: boolean;
  onRetract: () => Promise<void>;
  onEdit?: () => void;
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
      {onEdit && (
        <DropdownMenuItem onClick={onEdit}>Edit my review</DropdownMenuItem>
      )}
      <DropdownMenuItem keepOpenWhileLoading onClick={onRetract}>
        {retractLabel(approved)}
      </DropdownMenuItem>
    </DropdownMenu>
  );
}
