import { ReactNode, useState } from "react";
import { Box, Flex, IconButton, VisuallyHidden } from "@radix-ui/themes";
import { PiX } from "react-icons/pi";
import { DIMENSION_VALUES_LOOKBACK_DAYS } from "shared/experiments";
import {
  DimensionValuesEntry,
  DimensionValuesMode,
  DimensionValuesSource,
  DimensionValuesTraffic,
  DimensionValuesUpdate,
  MAX_DIMENSION_VALUES,
} from "shared/validators";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Checkbox from "@/ui/Checkbox";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import RadioGroup from "@/ui/RadioGroup";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import { useValuesRefresh } from "./useValuesRefresh";

const shareFormatter = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumSignificantDigits: 2,
});

// Null until edited, so a finished refresh shows its values
export type ValuesDraft = {
  mode: DimensionValuesMode;
  selected: string[];
  typedIn: string[];
} | null;

export function getValuesState(
  entry: DimensionValuesEntry,
  draft: ValuesDraft,
  traffic: DimensionValuesTraffic | null,
) {
  const mode = draft?.mode ?? entry.mode;
  const selected = draft?.selected ?? entry.values;
  const topValues = traffic?.topValues ?? [];
  const valuesToSave =
    mode === "custom"
      ? selected
      : topValues.length
        ? topValues.map((v) => v.value)
        : entry.values;
  const dirty =
    mode !== entry.mode ||
    (mode === "custom" &&
      (selected.length !== entry.values.length ||
        selected.some((v, i) => v !== entry.values[i])));
  return {
    mode,
    selected,
    typedIn: draft?.typedIn ?? [],
    topValues,
    valuesToSave,
    dirty,
    invalid: mode === "custom" && selected.length === 0,
    noTopValues:
      mode === "topValues" && !entry.values.length && !topValues.length,
  };
}

export function getValuesUpdate({
  source,
  dimension,
  mode,
  selected,
  run,
}: {
  source: DimensionValuesSource;
  dimension: string;
  mode: DimensionValuesMode;
  selected: string[];
  run: string | null;
}): DimensionValuesUpdate {
  const saveRun = run ? { run } : {};
  return mode === "custom"
    ? { source, dimension, mode, values: selected, ...saveRun }
    : { source, dimension, mode, ...saveRun };
}

export function ValuesRefreshCallouts({
  refresh: {
    run,
    refreshing,
    refreshFinished,
    foundNoTraffic,
    unsavedRun,
    error,
  },
  queryName,
  canSaveRun,
  inEmptyState = false,
}: {
  refresh: ReturnType<typeof useValuesRefresh>;
  queryName: string;
  canSaveRun: boolean;
  // The empty state says itself that values are loading or had no traffic
  inEmptyState?: boolean;
}) {
  return (
    <>
      {refreshing && !inEmptyState && (
        <Callout status="info" size="sm">
          Editing is paused while {queryName} refreshes.
        </Callout>
      )}
      {run && foundNoTraffic && !inEmptyState && (
        <Callout
          status="info"
          size="sm"
          dismissible
          id={`dimension-values-refresh-${run.id}`}
        >
          No traffic in {queryName} over the last{" "}
          {DIMENSION_VALUES_LOOKBACK_DAYS} days, so nothing was updated.
        </Callout>
      )}
      {refreshFinished && run?.status === "failed" && (
        <Callout status="error" size="sm">
          Values couldn&apos;t be refreshed: {run.error || "the query failed"}
        </Callout>
      )}
      {error && (
        <Callout status="error" size="sm">
          {error}
        </Callout>
      )}
      {unsavedRun && !canSaveRun && (
        <Callout status="info" size="sm">
          A refresh found new values in {queryName}, but saving them turns on
          pre-compute, which needs permission to edit this Data Source&apos;s
          settings.
        </Callout>
      )}
    </>
  );
}

export default function ValuesEditor({
  entry,
  traffic,
  draft,
  setDraft,
  disabled,
  headingActions,
  notice,
}: {
  entry: DimensionValuesEntry;
  traffic: DimensionValuesTraffic | null;
  draft: ValuesDraft;
  setDraft: (draft: ValuesDraft) => void;
  disabled: boolean;
  headingActions?: ReactNode;
  notice?: ReactNode;
}) {
  const [newValue, setNewValue] = useState("");
  const { mode, selected, typedIn, topValues, valuesToSave, noTopValues } =
    getValuesState(entry, draft, traffic);
  const setMode = (m: DimensionValuesMode) =>
    setDraft({ mode: m, selected: draft ? selected : valuesToSave, typedIn });
  const setSelected = (next: string[], nextTypedIn = typedIn) =>
    setDraft({ mode, selected: next, typedIn: nextTypedIn });

  const shares = new Map(topValues.map((v) => [v.value, v.share]));
  const customOptions = [
    ...new Set([
      ...topValues.map((v) => v.value),
      ...entry.values,
      ...typedIn,
      ...selected,
    ]),
  ];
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
    setSelected([...selected, trimmed], [...typedIn, trimmed]);
    setNewValue("");
  };

  const removeValue = (value: string) => {
    setSelected(
      selected.filter((v) => v !== value),
      typedIn.filter((v) => v !== value),
    );
  };

  return (
    <>
      <RadioGroup
        value={mode}
        setValue={(v) => setMode(v as DimensionValuesMode)}
        disabled={disabled}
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
          {headingActions}
        </Flex>

        {notice}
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
                              disabled={disabled || (!checked && atCap)}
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
                                <VisuallyHidden>Include {value}</VisuallyHidden>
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
                          shareFormatter.format(share)
                        )}
                      </TableCell>
                      {mode === "custom" && (
                        <TableCell>
                          {typedIn.includes(value) && (
                            <Flex align="center" justify="center">
                              <IconButton
                                type="button"
                                variant="ghost"
                                color="gray"
                                size="1"
                                // Ghost buttons' negative margin breaks centering
                                m="0"
                                aria-label={`Remove ${value}`}
                                disabled={disabled}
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
                      {otherUnknown
                        ? "—"
                        : shareFormatter.format(otherShare ?? 0)}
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
                          disabled={disabled || atCap}
                          onChange={(e) => setNewValue(e.target.value)}
                          onKeyDown={(e) => {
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
  );
}
