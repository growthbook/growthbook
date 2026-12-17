import { ReactNode, useRef, useState } from "react";
import { Box, Flex, IconButton, VisuallyHidden } from "@radix-ui/themes";
import { PiArrowClockwise, PiClock, PiListBullets, PiX } from "react-icons/pi";
import { ago, datetime } from "shared/dates";
import { DIMENSION_VALUES_LOOKBACK_DAYS } from "shared/experiments";
import {
  DimensionValuesEntry,
  DimensionValuesMode,
  DimensionValuesQuery,
  MAX_DIMENSION_VALUES,
} from "shared/validators";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import EmptyStateMessage from "@/components/EmptyStateMessage";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Badge from "@/ui/Badge";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import HelperText from "@/ui/HelperText";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Checkbox from "@/ui/Checkbox";
import ConfirmDialog from "@/ui/ConfirmDialog";
import RadioGroup from "@/ui/RadioGroup";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import Tooltip from "@/ui/Tooltip";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import styles from "./EditValuesModal.module.scss";

const shareFormatter = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumSignificantDigits: 2,
});

function formatShare(share: number): string {
  return shareFormatter.format(share);
}

export default function EditValuesModal({
  datasourceId,
  query,
  entry,
  canSaveRun,
  canRefresh,
  mutate,
  close,
}: {
  datasourceId: string;
  query: DimensionValuesQuery;
  entry: DimensionValuesEntry;
  // False when saving the latest refresh needs permissions the user lacks
  canSaveRun: boolean;
  // Refreshing runs queries on the Data Source
  canRefresh: boolean;
  // Resolves once the values are read again
  mutate: () => Promise<unknown>;
  close: () => void;
}) {
  const { apiCall } = useAuth();
  const { mutateDefinitions } = useDefinitions();
  const refreshDisabledReason = canRefresh
    ? null
    : "You don’t have permission to run queries on this Data Source.";
  const withRefreshReason = (control: ReactNode) => (
    <Tooltip content={refreshDisabledReason} enabled={!!refreshDisabledReason}>
      <Flex
        display="inline-flex"
        tabIndex={refreshDisabledReason ? 0 : undefined}
      >
        {control}
      </Flex>
    </Tooltip>
  );

  // Null until edited, so a finished refresh shows its values
  const [draft, setDraft] = useState<{
    mode: DimensionValuesMode;
    selected: string[];
  } | null>(null);
  const mode = draft?.mode ?? entry.mode;
  // Switching to a custom list starts from the current values
  const selected = draft?.selected ?? entry.values;
  const setMode = (m: DimensionValuesMode) => setDraft({ mode: m, selected });
  const setSelected = (next: string[]) => setDraft({ mode, selected: next });
  const [added, setAdded] = useState<string[]>([]);
  // The empty state only opens the modal; once left, both modes stay shown
  const [leftEmptyState, setLeftEmptyState] = useState(false);
  const [newValue, setNewValue] = useState("");
  const [refreshRunId, setRefreshRunId] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [confirmingClose, setConfirmingClose] = useState(false);
  // Lets the modal close after a save without asking to discard
  const saved = useRef(false);

  const run = query.latestRun;
  const refreshing =
    run?.status === "running" &&
    (refreshRunId === null || run.id === refreshRunId);
  const refreshFinished =
    refreshRunId !== null && run?.id === refreshRunId && !refreshing;
  // A finished refresh nobody saved, kept when the modal closes; it saves
  // along with the values. One that found nothing new only matters to the
  // modal that started it.
  const unsavedRun =
    run?.status === "succeeded" &&
    !run.saved &&
    (run.changedDimensions.length > 0 || run.id === refreshRunId)
      ? run
      : null;
  // Without permission to save the refresh, edits save without it
  const pendingRun = canSaveRun ? unsavedRun : null;
  const traffic = pendingRun ? entry.pendingTraffic : entry.traffic;
  const updated = pendingRun?.runStarted ?? query.lastUpdated;
  const topValues = traffic?.topValues ?? [];

  const dirty =
    mode !== entry.mode ||
    (mode === "custom" &&
      (selected.length !== entry.values.length ||
        selected.some((v, i) => v !== entry.values[i])));

  const shares = new Map(topValues.map((v) => [v.value, v.share]));
  const customOptions = [
    ...new Set([
      ...topValues.map((v) => v.value),
      ...entry.values,
      ...added,
      ...selected,
    ]),
  ];
  const valuesToSave =
    mode === "custom"
      ? selected
      : topValues.length
        ? topValues.map((v) => v.value)
        : entry.values;
  // Everything in traffic that isn't a value
  const inTraffic = valuesToSave.filter((v) => shares.has(v));
  const otherShare = traffic
    ? Math.max(
        0,
        1 - inTraffic.reduce((sum, v) => sum + (shares.get(v) ?? 0), 0),
      )
    : null;
  const otherCount =
    traffic?.totalValues !== null && traffic?.totalValues !== undefined
      ? Math.max(0, traffic.totalValues - inTraffic.length)
      : null;
  // A value outside the top 20 has no known share, so neither does Other
  const otherUnknown = valuesToSave.some((v) => !shares.has(v));
  const showOther =
    otherShare !== null &&
    (otherCount !== null ? otherCount > 0 : otherShare > 0);
  const atCap = selected.length >= MAX_DIMENSION_VALUES;
  const trimmed = newValue.trim();
  const canAdd = !!trimmed && !customOptions.includes(trimmed) && !atCap;

  const addValue = () => {
    if (!canAdd) return;
    setAdded((current) => [...current, trimmed]);
    setSelected([...selected, trimmed]);
    setNewValue("");
  };

  const removeValue = (value: string) => {
    setAdded((current) => current.filter((v) => v !== value));
    setSelected(selected.filter((v) => v !== value));
  };

  const startRefresh = async () => {
    setRefreshError(null);
    try {
      const res = await apiCall<{ run: { id: string } }>(
        `/datasource/${datasourceId}/dimension-values/refresh`,
        {
          method: "POST",
          body: JSON.stringify({
            source: { type: "exposureQuery", id: query.source.id },
          }),
        },
      );
      setRefreshRunId(res.run.id);
      await mutate();
    } catch (e) {
      setRefreshError(e.message);
    }
  };

  const cancelRefresh = async () => {
    setRefreshError(null);
    try {
      await apiCall(`/datasource/${datasourceId}/dimension-values/cancel`, {
        method: "POST",
        body: JSON.stringify({
          source: { type: "exposureQuery", id: query.source.id },
        }),
      });
      // A cancelled refresh isn't an error to report
      setRefreshRunId(null);
      await mutate();
    } catch (e) {
      setRefreshError(e.message);
    }
  };

  const hasAnyValues = entry.values.length > 0 || topValues.length > 0;
  const changedCount = pendingRun?.changedDimensions.length ?? 0;
  // Nothing to choose from yet, so the first step is getting values
  const noTopValues = mode === "topValues" && !hasAnyValues;
  const empty = noTopValues && !leftEmptyState;
  const refreshResult = !pendingRun
    ? null
    : !entry.values.length
      ? `Found ${topValues.length} ${topValues.length === 1 ? "value" : "values"}. Save to use them.`
      : changedCount === 0
        ? `Refresh found no new values in ${query.name}.`
        : `Refresh found new values for ${changedCount} ${changedCount === 1 ? "dimension" : "dimensions"} in ${query.name}. Save to use them.`;
  return (
    <ModalStandard
      open
      size="lg"
      header="Edit Values"
      subheader={`${query.name} (${query.identifierTypes.join(", ")})`}
      trackingEventModalType="edit-dimension-values"
      cta="Save"
      ctaEnabled={
        !refreshing &&
        (dirty ? mode === "topValues" || selected.length > 0 : !!pendingRun)
      }
      close={() => {
        // An empty custom list can't be saved, so it isn't worth keeping
        const unsaved = dirty && !(mode === "custom" && !selected.length);
        if (unsaved && !saved.current) setConfirmingClose(true);
        else close();
      }}
      submit={
        empty
          ? undefined
          : async () => {
              if (!dirty && !pendingRun) return;
              const run = pendingRun ? { run: pendingRun.id } : {};
              await apiCall(`/datasource/${datasourceId}/dimension-values`, {
                method: "PUT",
                body: JSON.stringify({
                  updates: [
                    mode === "custom"
                      ? {
                          source: query.source,
                          dimension: entry.dimension,
                          mode,
                          values: selected,
                          ...run,
                        }
                      : {
                          source: query.source,
                          dimension: entry.dimension,
                          mode,
                          ...run,
                        },
                  ],
                }),
              });
              await Promise.all([mutate(), mutateDefinitions()]);
              saved.current = true;
            }
      }
    >
      {confirmingClose && (
        <ConfirmDialog
          title="Discard your changes?"
          content="Your changes to these values haven't been saved."
          yesText="Discard"
          onConfirm={close}
          onCancel={() => setConfirmingClose(false)}
        />
      )}
      <Flex direction="column" gap="4">
        {refreshing && !empty && (
          <Callout status="info">
            Editing is paused while {query.name} refreshes.
          </Callout>
        )}
        {refreshFinished && run?.status === "failed" && (
          <Callout status="error">
            Values couldn&apos;t be refreshed: {run.error || "the query failed"}
          </Callout>
        )}
        {refreshError && <Callout status="error">{refreshError}</Callout>}
        {unsavedRun && !pendingRun && (
          <Callout status="info">
            A refresh found new values in {query.name}, but saving them turns on
            pre-compute, which needs permission to edit this Data Source&apos;s
            settings.
          </Callout>
        )}
        {empty ? (
          <Flex
            direction="column"
            align="center"
            gap="4"
            p="5"
            className={styles.emptyState}
          >
            <EmptyStateMessage
              icon={<PiListBullets size={20} />}
              title="No values yet"
              description={
                pendingRun
                  ? `No traffic in ${query.name} over the last ${DIMENSION_VALUES_LOOKBACK_DAYS} days. Add your own values instead.`
                  : `Get the most common values from the last ${DIMENSION_VALUES_LOOKBACK_DAYS} days of traffic, or add your own.`
              }
            />
            <Flex align="center" gap="4">
              {withRefreshReason(
                <Button
                  size="sm"
                  icon={<PiArrowClockwise />}
                  disabled={refreshing || !canRefresh}
                  onClick={startRefresh}
                >
                  {refreshing ? "Getting top values…" : "Get Top Values"}
                </Button>,
              )}
              {refreshing ? (
                withRefreshReason(
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!canRefresh}
                    onClick={cancelRefresh}
                  >
                    Cancel refresh
                  </Button>,
                )
              ) : (
                <Link
                  onClick={() => {
                    setLeftEmptyState(true);
                    setMode("custom");
                  }}
                >
                  Skip and Add Manually
                </Link>
              )}
            </Flex>
          </Flex>
        ) : (
          <>
            <RadioGroup
              value={mode}
              setValue={(v) => setMode(v as DimensionValuesMode)}
              disabled={refreshing}
              options={[
                {
                  value: "topValues",
                  label: "Top values from traffic",
                  description: `The most common values over the last ${DIMENSION_VALUES_LOOKBACK_DAYS} days.`,
                },
                {
                  value: "custom",
                  label: "Custom list",
                  description:
                    "Choose the values yourself. Anything else is grouped as Other.",
                },
              ]}
            />

            <Flex direction="column" gap="2">
              <Flex align="center" justify="between" gap="3">
                <Flex align="center" gap="2">
                  <Heading as="h3" size="sm" mb="0">
                    Values
                  </Heading>
                  <Badge
                    label={String(valuesToSave.length)}
                    color="gray"
                    variant="soft"
                    radius="full"
                  />
                </Flex>
                <Flex align="center" gap="3">
                  {updated && (
                    <Tooltip content={`Updated ${datetime(updated)}`}>
                      <Flex
                        display="inline-flex"
                        align="center"
                        gap="1"
                        tabIndex={0}
                      >
                        <Text size="sm" color="text-low">
                          <PiClock aria-label="Updated" />
                        </Text>
                        <Text size="sm" color="text-low">
                          {ago(updated)}
                        </Text>
                      </Flex>
                    </Tooltip>
                  )}
                  {withRefreshReason(
                    <Button
                      variant="outline"
                      size="sm"
                      icon={<PiArrowClockwise />}
                      disabled={refreshing || !canRefresh}
                      onClick={startRefresh}
                    >
                      {refreshing
                        ? "Refreshing…"
                        : noTopValues
                          ? "Get Top Values"
                          : "Refresh"}
                    </Button>,
                  )}
                  {refreshing &&
                    withRefreshReason(
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={!canRefresh}
                        onClick={cancelRefresh}
                      >
                        Cancel refresh
                      </Button>,
                    )}
                </Flex>
              </Flex>

              {pendingRun && refreshResult && (
                <Callout
                  status="info"
                  dismissible
                  id={`dimension-values-refresh-${pendingRun.id}`}
                >
                  {refreshResult}
                </Callout>
              )}
              {noTopValues ? (
                <Text color="text-low">
                  No values yet. Get top values to find the most common ones.
                </Text>
              ) : (
                <Table variant="list" stickyHeader={false} roundedCorners>
                  <TableHeader>
                    <TableRow>
                      {mode === "custom" && (
                        <TableColumnHeader width="44px">
                          <VisuallyHidden>Include</VisuallyHidden>
                        </TableColumnHeader>
                      )}
                      <TableColumnHeader>Value</TableColumnHeader>
                      <TableColumnHeader justify="end">
                        Share of traffic
                      </TableColumnHeader>
                      {mode === "custom" && (
                        <TableColumnHeader width="44px">
                          <VisuallyHidden>Remove</VisuallyHidden>
                        </TableColumnHeader>
                      )}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(mode === "custom" ? customOptions : valuesToSave).map(
                      (value) => {
                        const checked = selected.includes(value);
                        const share = shares.get(value);
                        return (
                          <TableRow key={value}>
                            {mode === "custom" && (
                              <TableCell>
                                <Flex justify="center">
                                  <Checkbox
                                    value={checked}
                                    disabled={refreshing || (!checked && atCap)}
                                    disabledMessage={
                                      !checked && atCap
                                        ? `Up to ${MAX_DIMENSION_VALUES} values`
                                        : undefined
                                    }
                                    setValue={(v) =>
                                      setSelected(
                                        v
                                          ? [...selected, value]
                                          : selected.filter((c) => c !== value),
                                      )
                                    }
                                    label={
                                      <VisuallyHidden>
                                        Include {value}
                                      </VisuallyHidden>
                                    }
                                  />
                                </Flex>
                              </TableCell>
                            )}
                            <TableCell>
                              <Text mono>{value}</Text>
                            </TableCell>
                            <TableCell justify="end">
                              {share === undefined ? (
                                <Text color="text-low">—</Text>
                              ) : (
                                formatShare(share)
                              )}
                            </TableCell>
                            {mode === "custom" && (
                              <TableCell>
                                {added.includes(value) && (
                                  <Flex align="center" justify="center">
                                    <IconButton
                                      type="button"
                                      variant="ghost"
                                      color="gray"
                                      size="1"
                                      // Ghost buttons pull in their padding, which
                                      // throws off the row's centering
                                      m="0"
                                      aria-label={`Remove ${value}`}
                                      disabled={refreshing}
                                      onClick={() => removeValue(value)}
                                    >
                                      <PiX />
                                    </IconButton>
                                  </Flex>
                                )}
                              </TableCell>
                            )}
                          </TableRow>
                        );
                      },
                    )}
                    {showOther && (
                      <TableRow>
                        {mode === "custom" && <TableCell />}
                        <TableCell>
                          <Text color="text-low">
                            Other
                            {otherCount !== null &&
                              !otherUnknown &&
                              ` (${otherCount} ${otherCount === 1 ? "value" : "values"})`}
                          </Text>
                        </TableCell>
                        <TableCell justify="end">
                          <Text color="text-low">
                            {otherUnknown ? "—" : formatShare(otherShare ?? 0)}
                          </Text>
                        </TableCell>
                        {mode === "custom" && <TableCell />}
                      </TableRow>
                    )}
                    {mode === "custom" && (
                      <TableRow>
                        <TableCell />
                        <TableCell colSpan={2}>
                          <Flex gap="2" align="start">
                            <Box flexGrow="1">
                              <TextField
                                size="sm"
                                aria-label="Add a value"
                                placeholder="Add a value"
                                value={newValue}
                                disabled={refreshing || atCap}
                                onChange={(e) => setNewValue(e.target.value)}
                                onKeyDown={(e) => {
                                  // Enter adds the value rather than submitting the modal
                                  if (e.key !== "Enter") return;
                                  e.preventDefault();
                                  addValue();
                                }}
                                helpText={
                                  atCap
                                    ? `Up to ${MAX_DIMENSION_VALUES} values. Clear one to add another.`
                                    : undefined
                                }
                              />
                            </Box>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={!canAdd}
                              onClick={addValue}
                            >
                              Add
                            </Button>
                          </Flex>
                        </TableCell>
                        <TableCell />
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              )}
              {mode === "custom" && selected.length === 0 && (
                <HelperText status="info">
                  Select or add at least one value to save a custom list.
                </HelperText>
              )}
            </Flex>
          </>
        )}
      </Flex>
    </ModalStandard>
  );
}
