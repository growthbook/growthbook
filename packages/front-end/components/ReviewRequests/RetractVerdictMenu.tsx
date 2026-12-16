import { ComponentProps, ReactNode } from "react";
import { DropdownMenu, DropdownMenuItem } from "@/ui/DropdownMenu";
import styles from "./ReviewRail.module.scss";

export function retractLabel(approved: boolean) {
  return approved ? "Retract approval" : "Retract change request";
}

// To take your verdict back, and where its thread is at hand, to edit what it
// says.
export function VerdictMenu({
  approved,
  onRetract,
  onEdit,
  ...menu
}: {
  approved: boolean;
  onRetract: () => Promise<void>;
  onEdit?: () => void;
} & Pick<
  ComponentProps<typeof DropdownMenu>,
  "trigger" | "menuSide" | "menuPlacement"
>) {
  return (
    <DropdownMenu variant="soft" {...menu}>
      {onEdit && (
        <DropdownMenuItem onClick={onEdit}>Edit my review</DropdownMenuItem>
      )}
      <DropdownMenuItem keepOpenWhileLoading onClick={onRetract}>
        {retractLabel(approved)}
      </DropdownMenuItem>
    </DropdownMenu>
  );
}

// Your own verdict's icon, wherever it shows, opening its menu.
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
    <VerdictMenu
      approved={approved}
      onRetract={onRetract}
      onEdit={onEdit}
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
    />
  );
}
