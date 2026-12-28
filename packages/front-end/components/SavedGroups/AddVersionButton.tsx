import { useFeatureIsOn } from "@growthbook/growthbook-react";
import { Flex } from "@radix-ui/themes";
import { PiCaretDown, PiDatabase, PiUploadSimple } from "react-icons/pi";
import { usePopulations } from "@/hooks/usePopulations";
import Button from "@/ui/Button";
import Tooltip from "@/ui/Tooltip";
import { DropdownMenu, DropdownMenuItem } from "@/ui/DropdownMenu";

/**
 * Whether to offer importing from a Population: the flag is on and there are
 * Populations to import from. A failed fetch counts, so the import dialog can
 * show the error.
 */
export function useCanImportFromPopulation(): boolean {
  const populationsFlag = useFeatureIsOn("populations");
  const { populations, error } = usePopulations(undefined, {
    enabled: populationsFlag,
  });
  return populationsFlag && (populations.length > 0 || !!error);
}

/**
 * Adds a version to a remote Saved Group: a menu of Upload CSV and Import from
 * Population, or just Upload CSV when importing isn't offered.
 */
export default function AddVersionButton({
  canImport,
  disabledReason,
  onUpload,
  onImport,
}: {
  canImport: boolean;
  /** Why the user can't add a version; null when they can. */
  disabledReason: string | null;
  onUpload: () => void;
  onImport: () => void;
}) {
  const label = canImport ? "Add version" : "Upload CSV";
  return (
    <Tooltip content={disabledReason ?? ""} enabled={!!disabledReason}>
      {/* A disabled button gets no hover or focus, so the wrapper takes focus
          and names the reason */}
      <span
        tabIndex={disabledReason ? 0 : undefined}
        role={disabledReason ? "group" : undefined}
        aria-label={
          disabledReason ? `${label} unavailable: ${disabledReason}` : undefined
        }
      >
        {canImport ? (
          <DropdownMenu
            menuPlacement="end"
            disabled={!!disabledReason}
            trigger={
              <Button
                variant="outline"
                icon={<PiCaretDown />}
                iconPosition="right"
                disabled={!!disabledReason}
              >
                {label}
              </Button>
            }
          >
            <DropdownMenuItem onClick={onUpload}>
              <Flex align="center" gap="2">
                <PiUploadSimple />
                Upload CSV
              </Flex>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onImport}>
              <Flex align="center" gap="2">
                <PiDatabase />
                Import from Population
              </Flex>
            </DropdownMenuItem>
          </DropdownMenu>
        ) : (
          <Button
            variant="outline"
            icon={<PiUploadSimple />}
            disabled={!!disabledReason}
            onClick={onUpload}
          >
            {label}
          </Button>
        )}
      </span>
    </Tooltip>
  );
}
