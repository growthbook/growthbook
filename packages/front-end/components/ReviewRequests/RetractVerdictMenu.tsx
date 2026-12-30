import { ComponentProps, ReactNode, useRef } from "react";
import { DropdownMenu, DropdownMenuItem } from "@/ui/DropdownMenu";
import styles from "./ReviewRail.module.scss";

export function retractLabel(approved: boolean) {
  return approved ? "Retract approval" : "Retract change request";
}

// Draws the menu with the form it opens to edit your review.
export type EditReview = (
  menu: (openForm: () => void) => ReactNode,
  side?: "top" | "bottom",
) => ReactNode;

// To take your verdict back, or to edit it or what it says.
export function VerdictMenu({
  approved,
  onRetract,
  onEdit,
  ...menu
}: {
  approved: boolean;
  onRetract: () => Promise<void>;
  onEdit?: EditReview;
} & Pick<
  ComponentProps<typeof DropdownMenu>,
  "trigger" | "menuSide" | "menuPlacement"
>) {
  const opensForm = useRef(false);
  const draw = (openForm?: () => void) => (
    <DropdownMenu
      variant="soft"
      {...menu}
      // Focus taken back to the menu's button would close the form.
      onCloseAutoFocus={(e) => {
        if (opensForm.current) e.preventDefault();
        opensForm.current = false;
      }}
    >
      {openForm && (
        <DropdownMenuItem
          onClick={() => {
            opensForm.current = true;
            openForm();
          }}
        >
          Edit my review
        </DropdownMenuItem>
      )}
      <DropdownMenuItem keepOpenWhileLoading onClick={onRetract}>
        {retractLabel(approved)}
      </DropdownMenuItem>
    </DropdownMenu>
  );
  return onEdit ? (
    <>
      {onEdit(
        draw,
        menu.menuSide === "top" || menu.menuSide === "bottom"
          ? menu.menuSide
          : undefined,
      )}
    </>
  ) : (
    draw()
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
  onEdit?: EditReview;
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
