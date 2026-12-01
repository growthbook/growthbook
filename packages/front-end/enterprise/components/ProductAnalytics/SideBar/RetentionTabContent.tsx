import { Flex } from "@radix-ui/themes";
import { getRetentionCohortCapError } from "shared/enterprise";
import {
  MAX_RETENTION_PERIODS,
  type ExplorationConfig,
  type RetentionDataset,
  type RetentionEvent,
  type RetentionPeriod,
} from "shared/validators";
import Text from "@/ui/Text";
import HelperText from "@/ui/HelperText";
import { Select, SelectItem } from "@/ui/Select";
import Field from "@/components/Forms/Field";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useExplorerContext } from "@/enterprise/components/ProductAnalytics/ExplorerContext";
import { getRetentionUnitOptions } from "@/enterprise/components/ProductAnalytics/util";
import RetentionEventSection from "./RetentionEventSection";

const PERIOD_LABELS: Record<RetentionPeriod, string> = {
  day: "Day",
  week: "Week",
  month: "Month",
};

export default function RetentionTabContent() {
  const { draftExploreState, setDraftExploreState } = useExplorerContext();
  const { getFactTableById } = useDefinitions();

  if (draftExploreState.dataset?.type !== "retention") return null;
  const dataset = draftExploreState.dataset;

  const updateDataset = (
    update: (dataset: RetentionDataset) => RetentionDataset,
  ) => {
    setDraftExploreState((prev) => {
      if (prev.dataset?.type !== "retention") return prev;
      const next = update(prev.dataset);
      // Keep the unit valid for the chosen fact tables, picking the first
      // shared identifier type when there's no valid choice yet.
      const unitOptions = getRetentionUnitOptions(next, getFactTableById);
      const unit =
        next.unit && unitOptions.includes(next.unit)
          ? next.unit
          : (unitOptions[0] ?? null);
      return { ...prev, dataset: { ...next, unit } } as ExplorationConfig;
    });
  };

  const updateEvent =
    (key: "startEvent" | "returnEvent") =>
    (update: (event: RetentionEvent) => RetentionEvent) =>
      updateDataset((prev) => {
        const event = update(prev[key]);
        // Most retention charts count any event on the same table as a
        // return, so a first start event pick seeds the return event too.
        const seedReturn =
          key === "startEvent" &&
          !prev.returnEvent.factTableId &&
          !!event.factTableId;
        return {
          ...prev,
          [key]: event,
          ...(seedReturn
            ? {
                returnEvent: {
                  factTableId: event.factTableId,
                  rowFilters: [],
                },
              }
            : {}),
        };
      });

  const unitOptions = getRetentionUnitOptions(dataset, getFactTableById);
  const cohortCapError = getRetentionCohortCapError(
    draftExploreState.dateRange,
    dataset.period,
  );
  const bothChosen =
    !!dataset.startEvent.factTableId && !!dataset.returnEvent.factTableId;

  return (
    <Flex direction="column" gap="4">
      <RetentionEventSection
        title="Start event"
        description="A unit's first time doing this puts it in a cohort."
        event={dataset.startEvent}
        onChange={updateEvent("startEvent")}
      />
      <RetentionEventSection
        title="Return event"
        description="Doing this in a later period counts as returning. Filter out events like emails sent, which users don't do themselves."
        event={dataset.returnEvent}
        onChange={updateEvent("returnEvent")}
      />
      <Flex
        direction="column"
        gap="3"
        p="3"
        style={{
          border: "1px solid var(--gray-a3)",
          borderRadius: "var(--radius-4)",
          backgroundColor: "var(--color-panel-translucent)",
        }}
      >
        <Flex direction="column" gap="2">
          <Text weight="medium">Count by</Text>
          {bothChosen && !unitOptions.length ? (
            <Text size="sm" color="text-low">
              The two fact tables share no identifier type. Choose fact tables
              with a common identifier.
            </Text>
          ) : (
            <Select
              value={dataset.unit ?? undefined}
              setValue={(unit) => updateDataset((prev) => ({ ...prev, unit }))}
              placeholder="Select identifier type..."
              disabled={!unitOptions.length}
            >
              {unitOptions.map((unit) => (
                <SelectItem key={unit} value={unit}>
                  {unit}
                </SelectItem>
              ))}
            </Select>
          )}
        </Flex>
        <Flex gap="3">
          <Flex direction="column" gap="2" style={{ flex: 1 }}>
            <Text weight="medium">Period</Text>
            <Select
              value={dataset.period}
              setValue={(period) =>
                updateDataset((prev) => ({
                  ...prev,
                  period: period as RetentionPeriod,
                }))
              }
            >
              {(Object.keys(PERIOD_LABELS) as RetentionPeriod[]).map((p) => (
                <SelectItem key={p} value={p}>
                  {PERIOD_LABELS[p]}
                </SelectItem>
              ))}
            </Select>
          </Flex>
          <Flex direction="column" gap="2" style={{ flex: 1 }}>
            <Text weight="medium">Periods shown</Text>
            <Field
              type="number"
              min={1}
              max={MAX_RETENTION_PERIODS}
              value={dataset.periodCount}
              onChange={(e) => {
                const value = Math.round(Number(e.currentTarget.value));
                if (!Number.isFinite(value)) return;
                updateDataset((prev) => ({
                  ...prev,
                  periodCount: Math.min(
                    MAX_RETENTION_PERIODS,
                    Math.max(1, value),
                  ),
                }));
              }}
            />
          </Flex>
        </Flex>
        {cohortCapError && (
          <HelperText status="error">{cohortCapError}</HelperText>
        )}
      </Flex>
    </Flex>
  );
}
