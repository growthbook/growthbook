import { ComponentProps, ReactNode, useRef } from "react";
import { Flex } from "@radix-ui/themes";
import {
  revisionStatusColor,
  revisionStatusIcon,
} from "@/components/Reviews/RevisionStatusBadge";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/ui/DropdownMenu";
import styles from "./ReviewRail.module.scss";

export function retractLabel(approved: boolean) {
  return approved ? "Retract approval" : "Retract change request";
}

// Draws the menu with a review form it can open.
export type ReviewFormMenu = (
  menu: (openForm: () => void) => ReactNode,
  side?: "top" | "bottom",
) => ReactNode;

export function VerdictMenu({
  approved,
  onRetract,
  onEdit,
  onSwitch,
  ...menu
}: {
  approved: boolean;
  onRetract: () => Promise<void>;
  onEdit?: ReviewFormMenu;
  // Gives the other verdict instead, as a new review.
  onSwitch?: ReviewFormMenu;
} & Pick<
  ComponentProps<typeof DropdownMenu>,
  "trigger" | "menuSide" | "menuPlacement"
>) {
  const opensForm = useRef(false);
  const other = approved ? "changes-requested" : "approved";
  const formItem = (label: ReactNode, openForm?: () => void) =>
    openForm && (
      <DropdownMenuItem
        onClick={() => {
          opensForm.current = true;
          openForm();
        }}
      >
        {label}
      </DropdownMenuItem>
    );
  const draw = (openSwitch?: () => void, openEdit?: () => void) => (
    <DropdownMenu
      variant="soft"
      {...menu}
      // Focus taken back to the menu's button would close the form.
      onCloseAutoFocus={(e) => {
        if (opensForm.current) e.preventDefault();
        opensForm.current = false;
      }}
    >
      {formItem("Edit my review", openEdit)}
      <DropdownMenuItem keepOpenWhileLoading onClick={onRetract}>
        {retractLabel(approved)}
      </DropdownMenuItem>
      {openSwitch && <DropdownMenuSeparator />}
      {formItem(
        <Flex align="center" gap="2">
          <Flex
            as="span"
            aria-hidden
            style={{ color: `var(--${revisionStatusColor(other)}-11)` }}
          >
            {revisionStatusIcon(other)}
          </Flex>
          {approved ? "Request changes…" : "Approve…"}
        </Flex>,
        openSwitch,
      )}
    </DropdownMenu>
  );
  const side =
    menu.menuSide === "top" || menu.menuSide === "bottom"
      ? menu.menuSide
      : undefined;
  const withEdit = (openSwitch?: () => void) =>
    onEdit
      ? onEdit((openEdit) => draw(openSwitch, openEdit), side)
      : draw(openSwitch);
  return <>{onSwitch ? onSwitch(withEdit, side) : withEdit()}</>;
}

export default function RetractVerdictMenu({
  approved,
  onRetract,
  onEdit,
  onSwitch,
  children,
}: {
  approved: boolean;
  onRetract: () => Promise<void>;
  onEdit?: ReviewFormMenu;
  onSwitch?: ReviewFormMenu;
  children: ReactNode;
}) {
  return (
    <VerdictMenu
      approved={approved}
      onRetract={onRetract}
      onEdit={onEdit}
      onSwitch={onSwitch}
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
