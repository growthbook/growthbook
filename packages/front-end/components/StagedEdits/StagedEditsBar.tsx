import { ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import clsx from "clsx";
import useBottomBarClearance from "@/hooks/useBottomBarClearance";
import { useNewAppShell } from "@/components/Layout/newAppShellContext";
import Button from "@/ui/Button";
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
  saveDisabled?: boolean;
  // Pinned to the window's bottom: across the Settings nav on Settings pages,
  // or "centered" on a page that sets --centered-column-width.
  pinned?: boolean | "centered";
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
          pinned === "centered" && styles.centered,
          newShell && styles.followsSidebar,
        )}
        role="region"
        aria-label="Unsaved changes"
      >
        {/* The target and actions each take a row of their own once they'd squeeze the summary. */}
        <Flex align="center" wrap="wrap" gapX="3" gapY="2">
          <Flex
            align="center"
            wrap="wrap"
            gapX="3"
            gapY="1"
            minWidth="0"
            className={styles.summary}
          >
            {changes}
            {/* Set apart from the controls it sits beside, and read out when a save fails. */}
            <Flex
              align="center"
              gap="3"
              className={styles.notes}
              aria-live="polite"
            >
              {notes}
            </Flex>
          </Flex>
          {target ? (
            <Box flexShrink="0" ml="auto" mr="3">
              {target}
            </Box>
          ) : null}
          <Flex align="center" gap="3" flexShrink="0" ml="auto">
            <Button
              variant="ghost"
              color="gray"
              disabled={saving}
              onClick={onDiscard}
            >
              Discard changes
            </Button>
            <Button disabled={saving || saveDisabled} onClick={onSave}>
              {saving ? "Saving..." : "Save"}
            </Button>
          </Flex>
        </Flex>
      </div>
    </>
  );
}
