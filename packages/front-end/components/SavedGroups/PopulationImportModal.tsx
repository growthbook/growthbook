import { useEffect, useRef, useState } from "react";
import { calculateProductAnalyticsDateRange } from "shared/enterprise";
import { SavedGroupInterface } from "shared/types/saved-group";
import {
  ExplorationDateRange,
  SavedGroupWarehouseImportResponse,
} from "shared/validators";
import { Flex } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import DateRangeCompareDropdown from "@/enterprise/components/ProductAnalytics/DateRangeCompareDropdown";
import {
  CHECK_INTERVAL_MS,
  UploadProgress,
  UploadStage,
  waitForUploadCheck,
} from "@/components/SavedGroups/RemoteSavedGroupUploadProgress";
import { usePopulationImportOptions } from "@/components/SavedGroups/usePopulationImportOptions";
import Modal from "@/ui/Modal";
import ModalForm, { useModalForm } from "@/ui/Modal/ModalForm";
import { Select, SelectItem } from "@/ui/Select";
import Text from "@/ui/Text";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Link from "@/ui/Link";
import TruncatedText from "@/ui/TruncatedText";

function SubmitButton({ disabled }: { disabled: boolean }) {
  const { loading } = useModalForm();
  return (
    <Button type="submit" disabled={disabled} loading={loading}>
      Import
    </Button>
  );
}

/** Ends server or browser error text with a period, to follow it with a next step. */
function asSentence(text: string) {
  return text.replace(/\.?$/, ".");
}

// Checks on a running import are reads, so a few dropped requests in a row
// are retried rather than ending the wait.
const MAX_CHECK_ATTEMPTS = 5;

/** The rule the picker applies, so a missing Population can be fixed. */
function ListedPopulationsRule({ attributeKey }: { attributeKey: string }) {
  return (
    <>
      A Population is listed when it&apos;s on a Data Source you can query with
      an identifier type linked to this group&apos;s{" "}
      <Text mono>{attributeKey}</Text> attribute.
    </>
  );
}

function formatUtcDate(date: Date) {
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

export default function PopulationImportModal({
  savedGroup,
  canUseVersion,
  close,
  onImported,
  onUseVersion,
}: {
  savedGroup: SavedGroupInterface;
  /** Whether the user can switch the group to the new version. */
  canUseVersion: boolean;
  close: () => void;
  onImported: () => Promise<void>;
  onUseVersion: (version: number) => void;
}) {
  const { apiCall } = useAuth();
  const attributeKey = savedGroup.attributeKey ?? "";
  const { options, populationCount, loading, error } =
    usePopulationImportOptions(attributeKey);

  const [populationId, setPopulationId] = useState<string | null>(null);
  const [unit, setUnit] = useState<string | null>(null);
  const [dateRange, setDateRange] = useState<ExplorationDateRange>({
    predefined: "last30Days",
  });
  const selected =
    options.find((o) => o.population.id === populationId) ?? options[0];
  const selectedUnit =
    unit !== null && selected?.units.includes(unit) ? unit : selected?.units[0];
  const resolvedDates = calculateProductAnalyticsDateRange(dateRange);

  const [stage, setStage] = useState<UploadStage | null>(null);
  // Stops polling once the modal is closed or unmounted. Set again on mount,
  // since a dev hot reload runs the cleanup without closing.
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);
  // The import keeps running on the server after this closes
  const closeModal = () => {
    closed.current = true;
    close();
  };

  // Gives up after MAX_CHECK_ATTEMPTS failures in a row. The import keeps
  // running on the server either way.
  const checkCall = async <T,>(url: string): Promise<T> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await apiCall<T>(url);
      } catch (e) {
        if (attempt >= MAX_CHECK_ATTEMPTS || closed.current) {
          throw new Error(
            `Couldn't check on the import: ${asSentence(e.message)} It may still be running. Close this and look for a new version in a few minutes. If none appears, start a new import.`,
          );
        }
        await new Promise((resolve) => setTimeout(resolve, CHECK_INTERVAL_MS));
      }
    }
  };

  const waitForImport = async (importId: string) => {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, CHECK_INTERVAL_MS));
      if (closed.current) return null;
      const { warehouseImport } = await checkCall<{
        warehouseImport: SavedGroupWarehouseImportResponse;
      }>(`/saved-groups/${savedGroup.id}/warehouse-imports/${importId}`);
      if (closed.current) return null;
      // Every import ends in one of these: the server fails one that dies
      if (
        warehouseImport.status === "success" ||
        warehouseImport.status === "error"
      ) {
        return warehouseImport;
      }
      // A queued import is running but has no start time yet
      setStage({
        type: warehouseImport.runStarted === null ? "queued" : "importing",
      });
    }
  };

  const importAndCheck = async () => {
    // Only what's on screen can be imported; the form hides while loading
    if (loading || !selected || !selectedUnit) return;
    setStage({ type: "importing" });
    const { warehouseImport } = await apiCall<{
      warehouseImport: SavedGroupWarehouseImportResponse;
    }>(`/saved-groups/${savedGroup.id}/warehouse-imports`, {
      method: "POST",
      body: JSON.stringify({
        source: {
          type: "population",
          populationId: selected.population.id,
          unit: selectedUnit,
          dateRange,
        },
      }),
    });
    const finished = await waitForImport(warehouseImport.id);
    if (!finished) return;
    if (finished.status === "error" || finished.uploadVersion === null) {
      // A failed or expired import can't be picked up again. The server says
      // what went wrong; the next step is always a new import.
      throw new Error(
        `${asSentence(finished.error ?? "The import failed")} Select Import to start a new one.`,
      );
    }
    const version = finished.uploadVersion;
    await onImported();
    if (closed.current) return;

    setStage({ type: "validating" });
    const status = await waitForUploadCheck(
      checkCall,
      savedGroup.id,
      version,
      () => closed.current,
    );
    if (!status) return;
    await onImported();
    if (closed.current) return;
    if (status.type === "invalid") {
      throw new Error(
        "The imported file is invalid, so the group won't use it. See the version's details for the problems found.",
      );
    }
    if (status.type === "valid") {
      setStage({ type: "valid", version, idCount: status.idCount });
    }
  };

  const submit = async () => {
    try {
      await importAndCheck();
    } catch (e) {
      if (closed.current) return;
      setStage(null);
      throw e;
    }
  };

  const formDisabled = stage !== null;

  return (
    <Modal.Root
      open={true}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) closeModal();
      }}
      trackingEventModalType="remote-saved-group-population-import"
    >
      <ModalForm onSubmit={submit}>
        <Modal.Header>
          <Modal.Title>Import from Population</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <Flex direction="column" gap="3">
            <Text as="p">
              Queries the Population&apos;s members in the date range and adds
              them as a new version of this group. Earlier versions stay until
              you delete them.
            </Text>
            {error ? (
              <Callout status="error">
                Could not load Populations: {error.message}. Close this and open
                Import from Population again to retry.
              </Callout>
            ) : loading ? (
              <Text color="text-low">Loading Populations...</Text>
            ) : !selected ? (
              <Callout status="info">
                No Population can fill this group.{" "}
                {!populationCount && "There are no Populations yet. "}
                <ListedPopulationsRule attributeKey={attributeKey} />{" "}
                <Link href="/populations">View Populations</Link>
              </Callout>
            ) : (
              <Flex direction="column" gap="4">
                <Flex direction="column" gap="1">
                  <Select
                    label="Population"
                    value={selected.population.id}
                    setValue={setPopulationId}
                    disabled={formDisabled}
                  >
                    {options.map(({ population }) => (
                      <SelectItem
                        key={population.id}
                        value={population.id}
                        textValue={population.name}
                      >
                        <TruncatedText
                          text={population.name}
                          maxWidth={400}
                          focusable={false}
                        />
                      </SelectItem>
                    ))}
                  </Select>
                  <Text as="p" size="sm" color="text-low">
                    <ListedPopulationsRule attributeKey={attributeKey} />
                  </Text>
                </Flex>
                <Flex direction="column" gap="1">
                  {selected.units.length > 1 ? (
                    <Select
                      label="Identifier type"
                      value={selectedUnit}
                      setValue={setUnit}
                      disabled={formDisabled}
                    >
                      {selected.units.map((u) => (
                        <SelectItem key={u} value={u} textValue={u}>
                          <Text mono>{u}</Text>
                        </SelectItem>
                      ))}
                    </Select>
                  ) : (
                    <>
                      <Text weight="semibold">Identifier type</Text>
                      <Text mono>{selectedUnit}</Text>
                    </>
                  )}
                  <Text size="sm" color="text-low">
                    Linked to the group&apos;s <Text mono>{attributeKey}</Text>{" "}
                    attribute on this Data Source.
                  </Text>
                </Flex>
                <Flex direction="column" gap="1">
                  <Text weight="semibold">Date range</Text>
                  <DateRangeCompareDropdown
                    fullWidth
                    fieldLabel="Date range"
                    value={{ dateRange, comparison: null }}
                    onChange={(next) => setDateRange(next.dateRange)}
                    disabled={formDisabled}
                  />
                  <Text size="sm" color="text-low">
                    {formatUtcDate(resolvedDates.startDate)} –{" "}
                    {formatUtcDate(resolvedDates.endDate)} (UTC). Imports up to{" "}
                    {selected.memberLimit.toLocaleString("en-US")} members.
                  </Text>
                </Flex>
              </Flex>
            )}
            {stage && <UploadProgress stage={stage} />}
            {stage && stage.type !== "valid" && (
              <Text as="p" size="sm" color="text-low">
                Closing this doesn&apos;t stop the import.
              </Text>
            )}
          </Flex>
        </Modal.Body>
        <Modal.Footer justify="between">
          <Modal.Close>
            <Button variant="ghost" onClick={closeModal}>
              {stage ? "Close" : "Cancel"}
            </Button>
          </Modal.Close>
          {stage?.type !== "valid" ? (
            <SubmitButton disabled={loading || !selected} />
          ) : (
            canUseVersion && (
              <Button
                onClick={() => {
                  closeModal();
                  onUseVersion(stage.version);
                }}
              >
                Add to revision
              </Button>
            )
          )}
        </Modal.Footer>
      </ModalForm>
    </Modal.Root>
  );
}
