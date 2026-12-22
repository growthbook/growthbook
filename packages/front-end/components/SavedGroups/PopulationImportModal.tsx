import { useState } from "react";
import { calculateProductAnalyticsDateRange } from "shared/enterprise";
import { SavedGroupInterface } from "shared/types/saved-group";
import {
  ExplorationDateRange,
  SavedGroupWarehouseImportResponse,
} from "shared/validators";
import { Flex } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import DateRangeCompareDropdown from "@/enterprise/components/ProductAnalytics/DateRangeCompareDropdown";
import { pollUntilDone } from "@/components/SavedGroups/RemoteSavedGroupUploadProgress";
import NewVersionModal, {
  asSentence,
  NewVersionContext,
} from "@/components/SavedGroups/NewVersionModal";
import { usePopulationImportOptions } from "@/components/SavedGroups/usePopulationImportOptions";
import { Select, SelectItem } from "@/ui/Select";
import Text from "@/ui/Text";
import Callout from "@/ui/Callout";
import Link from "@/ui/Link";
import TruncatedText from "@/ui/TruncatedText";

/** A check on the import that kept failing, with what to do next. */
function checkFailed(e: Error): never {
  throw new Error(
    `Couldn't check on the import: ${asSentence(e.message)} It may still be running. Close this and look for a new version in a few minutes. If none appears, start a new import.`,
  );
}

/** The rule the picker applies, so a missing Population can be fixed. */
function ListedPopulationsRule({ attributeKey }: { attributeKey: string }) {
  return (
    <>
      A Population is listed when it&apos;s in every Project this group is in,
      on a Data Source you can query, with an identifier type linked to this
      group&apos;s <Text mono>{attributeKey}</Text> attribute.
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
  const { options, populationCount, loading, error, experiments } =
    usePopulationImportOptions(attributeKey, savedGroup.projects ?? []);
  // An error when it leaves nothing to import, a warning beside what's listed.
  const experimentsFailed = (status: "error" | "warning") =>
    experiments.status === "failed" && (
      <Callout status={status}>
        Could not load experiments, so Populations that use one aren&apos;t
        listed. <Link onClick={experiments.retry}>Try again</Link>
      </Callout>
    );

  const [populationId, setPopulationId] = useState<string | null>(null);
  const [unit, setUnit] = useState<string | null>(null);
  // Null until chosen, so each Population starts on its own default. A chosen
  // range is kept when the Population changes.
  const [chosenDateRange, setChosenDateRange] =
    useState<ExplorationDateRange | null>(null);
  const selected =
    options.find((o) => o.population.id === populationId) ?? options[0];
  const dateRange: ExplorationDateRange = chosenDateRange ??
    selected?.defaultDateRange.dateRange ?? { predefined: "last30Days" };
  const phaseDates =
    selected?.defaultDateRange.basis === "experimentPhase"
      ? calculateProductAnalyticsDateRange(selected.defaultDateRange.dateRange)
      : null;
  const selectedUnit =
    unit !== null && selected?.units.includes(unit) ? unit : selected?.units[0];
  const resolvedDates = calculateProductAnalyticsDateRange(dateRange);

  const waitForImport = (
    importId: string,
    { setStage, isClosed }: NewVersionContext,
  ) =>
    pollUntilDone(async () => {
      const { warehouseImport } = await apiCall<{
        warehouseImport: SavedGroupWarehouseImportResponse;
      }>(`/saved-groups/${savedGroup.id}/warehouse-imports/${importId}`);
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
      return null;
    }, isClosed);

  const createVersion = async (context: NewVersionContext) => {
    // Only what's on screen can be imported; the form hides while loading
    if (loading || !selected || !selectedUnit) return null;
    context.setStage({ type: "importing" });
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
    const finished = await waitForImport(warehouseImport.id, context).catch(
      checkFailed,
    );
    if (!finished) return null;
    if (finished.status === "error" || finished.uploadVersion === null) {
      // A failed or expired import can't be picked up again. The server says
      // what went wrong; the next step is always a new import.
      throw new Error(
        `${asSentence(finished.error ?? "The import failed")} Select Import to start a new one.`,
      );
    }
    return {
      version: finished.uploadVersion,
      status: { type: "pending" as const },
    };
  };

  return (
    <NewVersionModal
      savedGroupId={savedGroup.id}
      title="Import from Population"
      trackingEventModalType="remote-saved-group-population-import"
      submitLabel="Import"
      submitDisabled={loading || !selected}
      invalidMessage="The imported file is invalid, so the group won't use it. See the version's details for the problems found."
      // The import keeps running on the server after this closes
      closeNote="Closing this doesn't stop the import."
      canUseVersion={canUseVersion}
      createVersion={createVersion}
      onVersionsChanged={onImported}
      onUseVersion={onUseVersion}
      close={close}
    >
      {({ disabled }) => (
        <>
          <Text as="p">
            Queries the Population&apos;s members in the date range and adds
            them as a new version of this group. Earlier versions stay until you
            delete them.
          </Text>
          {error ? (
            <Callout status="error">
              Could not load Populations: {error.message}. Close this and open
              Import from Population again to retry.
            </Callout>
          ) : loading ? (
            <Text color="text-low">Loading Populations...</Text>
          ) : !selected && experiments.status === "failed" ? (
            experimentsFailed("error")
          ) : !selected ? (
            <Callout status="info">
              No Population can fill this group.{" "}
              {!populationCount && "There are no Populations yet. "}
              <ListedPopulationsRule attributeKey={attributeKey} />{" "}
              <Link href="/populations">View Populations</Link>
            </Callout>
          ) : (
            <Flex direction="column" gap="4">
              {experimentsFailed("warning")}
              <Flex direction="column" gap="1">
                <Select
                  label="Population"
                  value={selected.population.id}
                  setValue={setPopulationId}
                  disabled={disabled}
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
                    disabled={disabled}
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
                  onChange={(next) => setChosenDateRange(next.dateRange)}
                  disabled={disabled}
                />
                <Text size="sm" color="text-low">
                  {formatUtcDate(resolvedDates.startDate)} –{" "}
                  {formatUtcDate(resolvedDates.endDate)} (UTC). Imports up to{" "}
                  {selected.memberLimit.toLocaleString("en-US")} members.
                </Text>
                {phaseDates &&
                  (chosenDateRange === null ? (
                    <Text size="sm" color="text-low">
                      These are the experiment&apos;s phase dates, which cover
                      every member of this Population.
                    </Text>
                  ) : (
                    <Callout status="info" size="sm">
                      This range replaces the experiment&apos;s phase dates (
                      {formatUtcDate(phaseDates.startDate)} –{" "}
                      {formatUtcDate(phaseDates.endDate)}). Members first
                      exposed outside it aren&apos;t imported.{" "}
                      {!disabled && (
                        <Link onClick={() => setChosenDateRange(null)}>
                          Reset to phase dates
                        </Link>
                      )}
                    </Callout>
                  ))}
              </Flex>
            </Flex>
          )}
        </>
      )}
    </NewVersionModal>
  );
}
