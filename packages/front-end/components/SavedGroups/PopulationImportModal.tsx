import { useEffect, useRef, useState } from "react";
import { calculateProductAnalyticsDateRange } from "shared/enterprise";
import { getWarehouseImportMemberLimit } from "shared/util";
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
import useFullFactTables from "@/hooks/useFullFactTables";
import DateRangeCompareDropdown from "@/enterprise/components/ProductAnalytics/DateRangeCompareDropdown";
import {
  CHECK_INTERVAL_MS,
  UploadProgress,
  UploadStage,
  waitForUploadCheck,
} from "@/components/SavedGroups/RemoteSavedGroupUploadProgress";
import { getPopulationImportUnits } from "@/components/SavedGroups/populationImportUnits";
import Modal from "@/ui/Modal";
import ModalForm, { useModalForm } from "@/ui/Modal/ModalForm";
import { Select, SelectItem } from "@/ui/Select";
import Text from "@/ui/Text";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Link from "@/ui/Link";
import TruncatedText from "@/ui/TruncatedText";
import HiddenPopulationsReasons, {
  countHiddenPopulations,
  HiddenPopulations,
} from "@/components/SavedGroups/HiddenPopulationsReasons";

function SubmitButton({
  disabled,
  resume,
}: {
  disabled: boolean;
  resume: boolean;
}) {
  const { loading } = useModalForm();
  return (
    <Button type="submit" disabled={disabled} loading={loading}>
      {resume ? "Resume import" : "Import"}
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
  const { getDatasourceById, getFactTableById } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const {
    populations,
    loading: populationsLoading,
    error: populationsError,
  } = usePopulations();
  const attributeKey = savedGroup.attributeKey ?? "";

  // Only Populations the server would accept: a SQL Data Source the user can
  // query, and an identifier type that fits (see getPopulationImportUnits).
  // Counts why others were left out, so the picker and an empty list say
  // only what applies.
  const hidden: HiddenPopulations = {
    link: 0,
    permission: 0,
    athena: 0,
    broken: [],
  };
  const queryable = populations.flatMap((population) => {
    const datasource = getDatasourceById(population.datasource);
    if (!datasource) return [];
    if (datasource.type === "athena") {
      hidden.athena++;
      return [];
    }
    if (
      !permissionsUtil.canRunProductAnalyticsExplorationQueries(
        datasource,
        "population",
      )
    ) {
      hidden.permission++;
      return [];
    }
    return [{ population, datasource }];
  });
  const checkUnits = (
    { population, datasource }: (typeof queryable)[number],
    getRuleFactTable: typeof getFactTableById,
  ) =>
    getPopulationImportUnits({
      population,
      datasource,
      attributeKey,
      getFactTableById: getRuleFactTable,
    });

  // The definitions list leaves out JSON sub-fields' types, so a threshold on
  // one looks invalid there. Populations that look broken are checked again
  // against their full Fact Tables, which the endpoint returns up to 50 at a
  // time. Deleted or unreadable Fact Tables aren't in the definitions.
  const firstPass = queryable.map((q) => ({
    ...q,
    result: checkUnits(q, getFactTableById),
  }));
  const recheckIds = [
    ...new Set(
      firstPass
        .filter((r) => r.result.excluded === "broken")
        .flatMap((r) => r.population.steps.map((s) => s.source.factTableId)),
    ),
  ]
    .filter((id) => getFactTableById(id))
    .slice(0, 50);
  const fullFactTables = useFullFactTables(recheckIds);
  // Waits for the full tables to answer. A failed request, or a table it left
  // out (deleted or unreadable since the definitions loaded), keeps the first
  // verdict rather than blocking every import.
  const loading = populationsLoading || !fullFactTables.settled;
  const getFullRuleFactTable = (id: string) => {
    const definition = getFactTableById(id);
    const full = fullFactTables.getById(id);
    return definition && full
      ? { ...definition, columns: full.columns }
      : definition;
  };

  const options = firstPass.flatMap((r) => {
    const { units, excluded: reason } =
      r.result.excluded === "broken"
        ? checkUnits(r, getFullRuleFactTable)
        : r.result;
    if (reason) {
      if (reason === "link") hidden.link++;
      else hidden.broken.push(r.population);
      return [];
    }
    return [
      {
        population: r.population,
        units,
        memberLimit: getWarehouseImportMemberLimit(r.datasource.type),
      },
    ];
  });

  const hiddenCount = countHiddenPopulations(hidden);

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
  // An import that started but whose version hasn't been checked yet, with
  // that version once it's known. Retrying after a failed poll resumes it
  // instead of starting another, so the inputs stay locked to what it used.
  const pending = useRef<{ importId: string; version: number | null } | null>(
    null,
  );
  const [locked, setLocked] = useState(false);
  const setPending = (
    next: { importId: string; version: number | null } | null,
  ) => {
    pending.current = next;
    setLocked(next !== null);
  };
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
    // Only what's on screen can be imported; the form hides while loading
    if (loading || !selected || !selectedUnit) return;
    if (pending.current === null) {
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
      setPending({ importId: warehouseImport.id, version: null });
    }
    const { importId } = pending.current ?? {};
    let version = pending.current?.version ?? null;
    if (version === null) {
      if (!importId) return;
      setStage({ type: "importing" });
      const finished = await waitForImport(importId);
      if (!finished) return;
      if (finished.status === "error" || finished.uploadVersion === null) {
        setPending(null);
        throw new Error(finished.error ?? "The import failed.");
      }
      version = finished.uploadVersion;
      setPending({ importId, version });
      await onImported();
      if (closed.current) return;
    }

    setStage({ type: "validating" });
    const status = await waitForUploadCheck(
      apiCall,
      savedGroup.id,
      version,
      () => closed.current,
    );
    if (!status) return;
    setPending(null);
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

  const formDisabled = stage !== null || locked;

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
            {populationsError ? (
              <Callout status="error">
                Could not load Populations: {populationsError.message}. Close
                this and open Import from Population again to retry.
              </Callout>
            ) : loading ? (
              <Text color="text-low">Loading Populations...</Text>
            ) : !selected ? (
              <Callout status="info">
                No Population can fill this group.{" "}
                {!populations.length && "There are no Populations yet. "}
                <HiddenPopulationsReasons
                  hidden={hidden}
                  attributeKey={attributeKey}
                />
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
                  {hiddenCount > 0 && (
                    <Text as="p" size="sm" color="text-low">
                      {hiddenCount}{" "}
                      {hiddenCount === 1
                        ? "Population isn't listed."
                        : "Populations aren't listed."}{" "}
                      <HiddenPopulationsReasons
                        hidden={hidden}
                        attributeKey={attributeKey}
                      />
                    </Text>
                  )}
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
            {locked && !stage && (
              <Text as="p" size="sm" color="text-low">
                This import already started, so its settings can&apos;t change.
                Select Resume import to keep checking it, or Close to choose
                different settings. Closing doesn&apos;t stop the import.
              </Text>
            )}
          </Flex>
        </Modal.Body>
        <Modal.Footer justify="between">
          <Modal.Close>
            <Button variant="ghost" onClick={closeModal}>
              {stage || locked ? "Close" : "Cancel"}
            </Button>
          </Modal.Close>
          {stage?.type !== "valid" ? (
            <SubmitButton
              disabled={loading || !selected}
              resume={locked && !stage}
            />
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
