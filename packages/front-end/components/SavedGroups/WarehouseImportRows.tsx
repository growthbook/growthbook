import { useEffect, useRef, useState } from "react";
import { ago, datetime } from "shared/dates";
import { SavedGroupWarehouseImportResponse } from "shared/validators";
import { Flex } from "@radix-ui/themes";
import { PiX } from "react-icons/pi";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";
import { Uploader } from "@/components/SavedGroups/RemoteSavedGroupUploadDetailsModal";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import { TableCell, TableRow } from "@/ui/Table";

/** How often the list checks on a running import. */
const RUNNING_IMPORT_POLL_MS = 5000;

const isRunning = (i: SavedGroupWarehouseImportResponse) =>
  i.status === "running";

/**
 * A group's imports that have no version yet: the running one, and recent
 * failures nobody dismissed. Calls `onFinished` when a running one ends, so
 * the versions list can pick up the version it made.
 */
export function useShownWarehouseImports({
  savedGroupId,
  enabled,
  onFinished,
}: {
  savedGroupId: string;
  enabled: boolean;
  onFinished: () => void;
}) {
  const { apiCall } = useAuth();
  const { data, mutate } = useApi<{
    warehouseImports: SavedGroupWarehouseImportResponse[];
  }>(`/saved-groups/${savedGroupId}/warehouse-imports`, {
    shouldRun: () => enabled,
    refreshInterval: (latest) =>
      latest?.warehouseImports.some(isRunning) ? RUNNING_IMPORT_POLL_MS : 0,
  });
  const warehouseImports = enabled ? (data?.warehouseImports ?? []) : [];

  const runningIds = warehouseImports
    .filter(isRunning)
    .map((i) => i.id)
    .join(",");
  const previousRunningIds = useRef(runningIds);
  useEffect(() => {
    const before = previousRunningIds.current.split(",").filter(Boolean);
    previousRunningIds.current = runningIds;
    if (before.some((id) => !runningIds.split(",").includes(id))) {
      onFinished();
    }
  }, [runningIds, onFinished]);

  const [dismissError, setDismissError] = useState<string | null>(null);
  /** Hides a failed import from the list. */
  const dismiss = async (importId: string) => {
    setDismissError(null);
    try {
      await apiCall(
        `/saved-groups/${savedGroupId}/warehouse-imports/${importId}/dismiss`,
        { method: "POST" },
      );
      await mutate();
    } catch (e) {
      setDismissError(`Couldn't dismiss the failed import: ${e.message}`);
    }
  };

  return { warehouseImports, mutate, dismiss, dismissError };
}

function ImportStatus({
  status,
  runStarted,
  error,
}: SavedGroupWarehouseImportResponse) {
  if (status === "error") {
    return (
      <Flex direction="column" gap="1" align="start">
        <Badge label="Import failed" color="red" />
        {error && (
          <Text size="sm" color="text-low">
            {error}
          </Text>
        )}
      </Flex>
    );
  }
  // A queued import is running but has no start time yet
  return runStarted === null ? (
    <Badge label="Queued" color="gray" />
  ) : (
    <Badge label="Importing" color="violet" />
  );
}

/**
 * An import in the versions table. It has no version number until it
 * finishes; a failed one stays until dismissed.
 */
export function WarehouseImportRow({
  warehouseImport,
  dismissDisabledReason,
  onDismiss,
}: {
  warehouseImport: SavedGroupWarehouseImportResponse;
  /** Why the user can't dismiss it; null when they can. */
  dismissDisabledReason: string | null;
  onDismiss: () => Promise<void>;
}) {
  const [dismissing, setDismissing] = useState(false);
  const dismiss = async () => {
    setDismissing(true);
    try {
      await onDismiss();
    } finally {
      setDismissing(false);
    }
  };

  return (
    <TableRow align="center">
      <TableCell />
      <TableCell>
        <Text color="text-low" aria-label="No version yet">
          –
        </Text>
      </TableCell>
      <TableCell>{warehouseImport.fileName}</TableCell>
      <TableCell>Population</TableCell>
      <TableCell>
        <ImportStatus {...warehouseImport} />
      </TableCell>
      <TableCell />
      <TableCell title={datetime(warehouseImport.dateCreated)}>
        {ago(warehouseImport.dateCreated)} by{" "}
        <Uploader createdBy={warehouseImport.createdBy} />
      </TableCell>
      <TableCell />
      <TableCell>
        {warehouseImport.status === "error" && (
          <Tooltip content={dismissDisabledReason ?? "Dismiss"}>
            {/* A disabled button gets no hover events, so the tooltip wraps
                a span */}
            <span>
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Dismiss failed import of ${warehouseImport.fileName}`}
                disabled={!!dismissDisabledReason}
                loading={dismissing}
                onClick={dismiss}
              >
                <PiX />
              </Button>
            </span>
          </Tooltip>
        )}
      </TableCell>
    </TableRow>
  );
}
