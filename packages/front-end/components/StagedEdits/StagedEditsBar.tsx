import { ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import clsx from "clsx";
import useBottomBarClearance from "@/hooks/useBottomBarClearance";
import { useNewAppShell } from "@/components/Layout/newAppShellContext";
import Button from "@/ui/Button";
import Tooltip from "@/ui/Tooltip";
import styles from "./StagedEditsBar.module.scss";

export const EDITS_BLOCKED_REASON = "Save or discard your changes first.";

/** Appears once something on the page is edited, and is the only way to write it. */
export default function StagedEditsBar({
  changes,
  notes,
  target,
  saving,
  saveDisabled = false,
  pinned = false,
  onDiscard,
  onSave,
}: {
  // What's unsaved: StagedChangesPopover's list, or a label when nothing can
  // be listed apart (something new, or edits that rewrite each other).
  changes: ReactNode;
  // Warnings and errors, beside the buttons.
  notes?: ReactNode;
  // Where Save writes, before the buttons.
  target?: ReactNode;
  saving: boolean;
  // A reason shows on the disabled Save.
  saveDisabled?: boolean | string;
  // On Settings pages: pinned to the window's bottom, across the Settings nav.
  pinned?: boolean;
  onDiscard: () => void;
  onSave: () => void;
}) {
  const barRef = useBottomBarClearance<HTMLDivElement>();
  const newShell = useNewAppShell() === true;
  return (
    <>
      {/* Room for the pinned bar under the page's last item. */}
      {pinned && <div className={styles.pinnedSpacer} />}
      <div
        ref={barRef}
        className={clsx(
          styles.bar,
          pinned && styles.pinned,
          newShell && styles.followsSidebar,
        )}
        role="region"
        aria-label="Unsaved changes"
      >
        <Flex align="center" gap="3">
          {changes}
          <Box flexGrow="1" />
          {/* Set apart from the controls it sits beside, and read out when a save fails. */}
          <Flex align="center" gap="3" mr="3" aria-live="polite">
            {notes}
          </Flex>
          {target ? <Box mr="3">{target}</Box> : null}
          <Button
            variant="ghost"
            color="gray"
            disabled={saving}
            onClick={onDiscard}
          >
            Discard changes
          </Button>
          <Tooltip
            content={typeof saveDisabled === "string" ? saveDisabled : ""}
            enabled={typeof saveDisabled === "string" && !saving}
          >
            <Button disabled={saving || !!saveDisabled} onClick={onSave}>
              {saving ? "Saving..." : "Save"}
            </Button>
          </Tooltip>
        </Flex>
      </div>
    </>
  );
}
