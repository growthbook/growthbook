import { useEffect, useRef, useState } from "react";
import { calculateProductAnalyticsDateRange } from "shared/enterprise";
import {
  getUserIdTypesForAttribute,
  getWarehouseImportMemberLimit,
} from "shared/util";
import { SavedGroupInterface } from "shared/types/saved-group";
import {
  ExplorationDateRange,
  SavedGroupWarehouseImportResponse,
} from "shared/validators";
import { Flex } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { usePopulations } from "@/hooks/usePopulations";
import DateRangeCompareDropdown from "@/enterprise/components/ProductAnalytics/DateRangeCompareDropdown";
import {
  CHECK_INTERVAL_MS,
  UploadProgress,
  UploadStage,
  waitForUploadCheck,
} from "@/components/SavedGroups/RemoteSavedGroupUploadProgress";
import Modal from "@/ui/Modal";
import ModalForm, { useModalForm } from "@/ui/Modal/ModalForm";
import { Select, SelectItem } from "@/ui/Select";
import Text from "@/ui/Text";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Link from "@/ui/Link";

function SubmitButton({ disabled }: { disabled: boolean }) {
  const { loading } = useModalForm();
  return (
    <Button type="submit" disabled={disabled} loading={loading}>
      Import
    </Button>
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
  const { getDatasourceById } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const {
    populations,
    loading: populationsLoading,
    error: populationsError,
  } = usePopulations();
  const attributeKey = savedGroup.attributeKey ?? "";

  // Only Populations the server would accept: a SQL Data Source the user can
  // query, counting members by an identifier type linked to the attribute
  const options = populations.flatMap((population) => {
    const datasource = getDatasourceById(population.datasource);
    if (
      !datasource ||
      datasource.type === "athena" ||
      !permissionsUtil.canRunProductAnalyticsExplorationQueries(
        datasource,
        "population",
      )
    ) {
      return [];
    }
    const linked = getUserIdTypesForAttribute(
      datasource.settings?.userIdTypes ?? [],
      attributeKey,
    );
    const units = population.userIdTypes.filter((u) => linked.includes(u));
    const memberLimit = getWarehouseImportMemberLimit(datasource.type);
    return units.length ? [{ population, units, memberLimit }] : [];
  });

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
  // An import that started but hasn't finished. Retrying after a failed poll
  // waits for it again instead of starting another.
  const running = useRef<string | null>(null);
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

  const waitForImport = async (importId: string) => {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, CHECK_INTERVAL_MS));
      if (closed.current) return null;
      const { warehouseImport } = await apiCall<{
        warehouseImport: SavedGroupWarehouseImportResponse;
      }>(`/saved-groups/${savedGroup.id}/warehouse-imports/${importId}`);
      if (closed.current) return null;
      // Every import ends in one of these: the server fails one that dies or
      // runs too long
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
    if (!selected || !selectedUnit) return;
    setStage({ type: "importing" });
    if (running.current === null) {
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
      running.current = warehouseImport.id;
    }
    const finished = await waitForImport(running.current);
    if (!finished) return;
    running.current = null;
    if (finished.status === "error" || finished.uploadVersion === null) {
      throw new Error(finished.error ?? "The import failed.");
    }
    const version = finished.uploadVersion;
    await onImported();
    if (closed.current) return;

    setStage({ type: "validating" });
    const status = await waitForUploadCheck(
      apiCall,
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
          <Text as="p" mb="3">
            Queries the Population&apos;s members in the date range and adds
            them as a new version of this group. Earlier versions stay until you
            delete them.
          </Text>
          {populationsError ? (
            <Callout status="error">
              Could not load Populations: {populationsError.message}
            </Callout>
          ) : populationsLoading ? (
            <Text color="text-low">Loading Populations...</Text>
          ) : !selected ? (
            <Callout status="info">
              No Population can fill this group. A Population needs an
              identifier type linked to the <code>{attributeKey}</code>{" "}
              attribute on its Data Source, and you need permission to query
              that Data Source.{" "}
              <Link href="/populations">View Populations</Link>
            </Callout>
          ) : (
            <Flex direction="column" gap="4">
              <Select
                label="Population"
                value={selected.population.id}
                setValue={setPopulationId}
                disabled={formDisabled}
              >
                {options.map(({ population }) => (
                  <SelectItem key={population.id} value={population.id}>
                    {population.name}
                  </SelectItem>
                ))}
              </Select>
              <Flex direction="column" gap="1">
                {selected.units.length > 1 ? (
                  <Select
                    label="Unit"
                    value={selectedUnit}
                    setValue={setUnit}
                    disabled={formDisabled}
                  >
                    {selected.units.map((u) => (
                      <SelectItem key={u} value={u}>
                        {u}
                      </SelectItem>
                    ))}
                  </Select>
                ) : (
                  <>
                    <Text weight="semibold">Unit</Text>
                    <Text mono>{selectedUnit}</Text>
                  </>
                )}
                <Text size="sm" color="text-low">
                  The identifier type linked to the group&apos;s{" "}
                  <code>{attributeKey}</code> attribute on this Data Source.
                </Text>
              </Flex>
              <Flex direction="column" gap="1">
                <Text weight="semibold">Date range</Text>
                <DateRangeCompareDropdown
                  fullWidth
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
        </Modal.Body>
        <Modal.Footer justify="between">
          <Modal.Close>
            <Button variant="ghost" onClick={closeModal}>
              {stage ? "Close" : "Cancel"}
            </Button>
          </Modal.Close>
          {stage?.type !== "valid" ? (
            <SubmitButton disabled={!selected} />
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
