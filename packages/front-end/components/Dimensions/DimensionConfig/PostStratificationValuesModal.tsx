import { ReactNode, useRef, useState } from "react";
import clsx from "clsx";
import { Flex, Progress } from "@radix-ui/themes";
import { PiArrowClockwise, PiWarningFill } from "react-icons/pi";
import { ago, datetime } from "shared/dates";
import {
  getColumnsWithValues,
  getExperimentDimensionKey,
  MAX_PRECOMPUTED_DIMENSION_CELLS,
} from "shared/experiments";
import {
  DimensionValuesQuery,
  GetDimensionValuesResponse,
} from "shared/validators";
import {
  DataSourceInterfaceWithParams,
  ExposureQuery,
} from "shared/types/datasource";
import useApi from "@/hooks/useApi";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import LoadingSpinner from "@/components/LoadingSpinner";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import ConfirmDialog from "@/ui/ConfirmDialog";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import { getPostStratificationBudget } from "./dimensionConfigRows";
import ValuesEditor, {
  getValuesState,
  getValuesUpdate,
  ValuesDraft,
} from "./ValuesEditor";
import { useValuesRefresh } from "./useValuesRefresh";
import IdentifierTypeBadges, {
  MAX_SUBHEADER_IDENTIFIER_TYPES,
} from "./IdentifierTypeBadges";
import styles from "./PostStratificationValuesModal.module.scss";

const MODE_LABELS = { topValues: "Top Values", custom: "Custom List" };

type Props = {
  datasource: DataSourceInterfaceWithParams;
  query: ExposureQuery;
  // Post-stratification order, as shown on the page
  list: string[];
  nVariations: number;
  close: () => void;
};

export function getOverLimitText(names: string, nVariations: number) {
  return `Over the ${MAX_PRECOMPUTED_DIMENSION_CELLS.toLocaleString()}-cell limit for ${nVariations}-variation experiments, so ${names} won't be used for them.`;
}

export default function PostStratificationValuesModal(props: Props) {
  const { datasource, query, close } = props;
  const { data, error, mutate } = useApi<GetDimensionValuesResponse>(
    `/datasource/${datasource.id}/dimension-values?query=${encodeURIComponent(query.id)}`,
    {
      // Keeps "Refreshing…" current while a values run is going
      refreshInterval: (latest) =>
        latest?.queries.some((q) => q.latestRun?.status === "running")
          ? 3000
          : 0,
    },
  );
  const valuesQuery = data?.queries.find((q) => q.source.id === query.id);

  if (!valuesQuery) {
    return (
      <ModalStandard
        open
        size="lg"
        header="Edit Values"
        subheader={query.name}
        trackingEventModalType="edit-post-stratification-values"
        close={close}
        closeCta="Close"
      >
        {error || data ? (
          <Callout status="error">
            There was an error loading {query.name}&apos;s values.
          </Callout>
        ) : (
          <LoadingSpinner />
        )}
      </ModalStandard>
    );
  }
  return (
    <ValuesModalContent {...props} valuesQuery={valuesQuery} mutate={mutate} />
  );
}

function ValuesModalContent({
  datasource,
  query,
  list,
  nVariations,
  close,
  valuesQuery,
  mutate,
}: Props & {
  valuesQuery: DimensionValuesQuery;
  mutate: () => Promise<unknown>;
}) {
  const { apiCall } = useAuth();
  const { mutateDefinitions } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const refresh = useValuesRefresh({
    datasourceId: datasource.id,
    query: valuesQuery,
    mutate,
  });
  const [drafts, setDrafts] = useState<Record<string, ValuesDraft>>({});
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [confirmingClose, setConfirmingClose] = useState(false);
  // Lets the modal close after a save without asking to discard
  const saved = useRef(false);

  const settings = datasource.settings;
  // Saving a refresh fills every Top Values column it covers, so a column
  // without values or a setting turns pre-compute on
  const runTurnsOnPrecompute =
    !!settings.exposureDimensionSettingsConfirmed &&
    (query.dimensions ?? []).some(
      (c) =>
        valuesQuery.latestRun?.changedDimensions.includes(
          getExperimentDimensionKey(c),
        ) &&
        !getColumnsWithValues(query).has(c) &&
        !settings.exposureDimensionSettings?.some(
          (s) => s.dimension === getExperimentDimensionKey(c),
        ),
    );
  const canSaveRun =
    !runTurnsOnPrecompute ||
    permissionsUtil.canUpdateDataSourceSettings(datasource);
  const canRefresh = permissionsUtil.canRunHealthQueries(datasource);

  const { run, refreshing, refreshFinished, unsavedRun } = refresh;
  // Without permission to save the refresh, edits save without it
  const pendingRun = canSaveRun ? unsavedRun : null;

  const items = getPostStratificationBudget(
    query,
    list,
    nVariations,
  ).rows.flatMap((row) => {
    const entry = valuesQuery.dimensions.find(
      (d) => d.dimension === row.dimension,
    );
    if (!entry) return [];
    const traffic = pendingRun ? entry.pendingTraffic : entry.traffic;
    const draft = drafts[row.dimension] ?? null;
    return [
      {
        ...row,
        entry,
        traffic,
        draft,
        ...getValuesState(entry, draft, traffic),
      },
    ];
  });
  const edited = items.filter((i) => i.dirty);
  const invalid = edited.filter((i) => i.invalid);
  const selected =
    items.find((i) => i.dimension === selectedKey) ?? items[0] ?? null;

  // The query as saving would leave it, for the cells it would use
  const savedValues = new Map(
    items.map((i) => [
      i.column,
      i.dirty || pendingRun ? i.valuesToSave : i.entry.values,
    ]),
  );
  const afterQuery: ExposureQuery = {
    ...query,
    dimensionMetadata: (query.dimensionMetadata ?? []).map((m) =>
      savedValues.has(m.dimension)
        ? { ...m, specifiedSlices: savedValues.get(m.dimension) ?? [] }
        : m,
    ),
  };
  const after = getPostStratificationBudget(afterQuery, list, nVariations);
  const fits = new Map(after.rows.map((r) => [r.dimension, r.fits]));
  const overLimit = after.cells > MAX_PRECOMPUTED_DIMENSION_CELLS;

  const refreshReason = !canRefresh
    ? "You don’t have permission to run queries on this Data Source."
    : edited.length
      ? "Save or cancel your changes before refreshing"
      : null;
  const withReason = (reason: string | null, control: ReactNode) => (
    <Tooltip content={reason} enabled={!!reason}>
      <Flex display="inline-flex" tabIndex={reason ? 0 : undefined}>
        {control}
      </Flex>
    </Tooltip>
  );
  const updated = pendingRun?.runStarted ?? valuesQuery.lastUpdated;
  const changedCount = pendingRun?.changedDimensions.length ?? 0;

  const updates = edited.length
    ? edited
    : // A refresh saves through any one dimension
      pendingRun
      ? items.slice(0, 1)
      : [];

  return (
    <ModalStandard
      open
      size="lg"
      header="Edit Values"
      subheader={
        <Flex as="span" align="center" gap="2" wrap="wrap">
          <span>{query.name}</span>
          <IdentifierTypeBadges
            types={valuesQuery.identifierTypes}
            max={MAX_SUBHEADER_IDENTIFIER_TYPES}
            explain
          />
        </Flex>
      }
      trackingEventModalType="edit-post-stratification-values"
      cta="Save"
      ctaEnabled={!refreshing && updates.length > 0 && !invalid.length}
      ctaDisabledReason={
        refreshing
          ? "Wait for the refresh to finish before saving."
          : invalid.length
            ? `Select or add at least one value for ${invalid.map((i) => i.column).join(", ")}.`
            : undefined
      }
      flushBody
      secondaryAction={
        edited.length > 0 ? (
          <Text color="text-low">
            {edited.length} {edited.length === 1 ? "dimension" : "dimensions"}{" "}
            edited
          </Text>
        ) : undefined
      }
      close={() => {
        // An empty custom list can't be saved, so it isn't worth keeping
        const unsaved = edited.some((i) => !i.invalid);
        if (unsaved && !saved.current) setConfirmingClose(true);
        else close();
      }}
      submit={async () => {
        if (!updates.length) return;
        await apiCall(`/datasource/${datasource.id}/dimension-values`, {
          method: "PUT",
          body: JSON.stringify({
            updates: updates.map((i) =>
              getValuesUpdate({
                source: valuesQuery.source,
                dimension: i.dimension,
                mode: i.mode,
                selected: i.selected,
                run: pendingRun?.id ?? null,
              }),
            ),
          }),
        });
        await Promise.all([mutate(), mutateDefinitions()]);
        saved.current = true;
      }}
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
      <Flex className={styles.body}>
        <nav className={styles.nav} aria-label="Post-stratified dimensions">
          <Flex direction="column" gap="1" px="2">
            <Heading as="h3" size="sm" mb="0">
              Dimensions
            </Heading>
            <Flex align="center" justify="between" gap="2">
              {updated ? (
                <Tooltip content={`Updated ${datetime(updated)}`}>
                  <Flex display="inline-flex" tabIndex={0}>
                    <Text size="sm" color="text-low">
                      {ago(updated)}
                    </Text>
                  </Flex>
                </Tooltip>
              ) : (
                <span />
              )}
              {refreshing ? (
                withReason(
                  canRefresh ? null : refreshReason,
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!canRefresh}
                    onClick={refresh.cancel}
                  >
                    Cancel refresh
                  </Button>,
                )
              ) : refreshReason ? (
                withReason(
                  refreshReason,
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<PiArrowClockwise />}
                    disabled
                  >
                    Refresh
                  </Button>,
                )
              ) : (
                <Tooltip content="Refresh values for all dimensions">
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<PiArrowClockwise />}
                    onClick={refresh.start}
                  >
                    Refresh
                  </Button>
                </Tooltip>
              )}
            </Flex>
          </Flex>

          <Flex direction="column" gap="1">
            {items.map((item, i) => (
              <button
                key={item.dimension}
                type="button"
                className={clsx(
                  styles.item,
                  item.dimension === selected?.dimension && styles.itemSelected,
                )}
                aria-current={
                  item.dimension === selected?.dimension ? "true" : undefined
                }
                onClick={() => setSelectedKey(item.dimension)}
              >
                <Text size="sm" color="text-low">
                  {i + 1}
                </Text>
                <Flex align="center" gap="2" minWidth="0">
                  <Text weight="medium" truncate>
                    {item.column}
                  </Text>
                  {fits.get(item.dimension) === false && (
                    <Tooltip
                      content={getOverLimitText(item.column, nVariations)}
                    >
                      <Flex as="span" flexShrink="0">
                        <PiWarningFill
                          color="var(--amber-11)"
                          role="img"
                          aria-label="Over the cell limit"
                        />
                      </Flex>
                    </Tooltip>
                  )}
                </Flex>
                <Text size="sm" color="text-mid">
                  {item.valuesToSave.length}
                </Text>
                <span className={styles.itemSource}>
                  <Text size="sm" color="text-low">
                    {MODE_LABELS[item.mode]}
                  </Text>
                  {item.dirty && (
                    <Text size="sm" color="text-low" fontStyle="italic">
                      Edited
                    </Text>
                  )}
                </span>
              </button>
            ))}
          </Flex>

          <Flex direction="column" gap="1" className={styles.total}>
            <Progress
              size="2"
              color={overLimit ? "amber" : "gray"}
              value={Math.min(
                100,
                (after.cells / MAX_PRECOMPUTED_DIMENSION_CELLS) * 100,
              )}
              aria-label="Cells used"
              getValueLabel={() =>
                `${after.cells.toLocaleString()} of ${MAX_PRECOMPUTED_DIMENSION_CELLS.toLocaleString()} cells`
              }
            />
            <Text size="sm" color="text-low">
              <span
                style={{ color: overLimit ? "var(--amber-11)" : undefined }}
              >
                <Text
                  size="sm"
                  weight="medium"
                  color={overLimit ? undefined : "text-high"}
                >
                  {after.cells.toLocaleString()}
                </Text>
              </span>{" "}
              / {MAX_PRECOMPUTED_DIMENSION_CELLS.toLocaleString()} cells
            </Text>
            <Text size="sm" color="text-low">
              For {nVariations}-variation experiments
            </Text>
          </Flex>
        </nav>

        <Flex direction="column" gap="4" className={styles.pane}>
          {refreshing && (
            <Callout status="info">
              Editing is paused while {query.name} refreshes.
            </Callout>
          )}
          {refreshFinished && run?.status === "failed" && (
            <Callout status="error">
              Values couldn&apos;t be refreshed:{" "}
              {run.error || "the query failed"}
            </Callout>
          )}
          {refresh.error && <Callout status="error">{refresh.error}</Callout>}
          {unsavedRun && !pendingRun && (
            <Callout status="info">
              A refresh found new values in {query.name}, but saving them turns
              on pre-compute, which needs permission to edit this Data
              Source&apos;s settings.
            </Callout>
          )}
          {pendingRun && (
            <Callout
              status="info"
              dismissible
              id={`dimension-values-refresh-${pendingRun.id}`}
            >
              {changedCount === 0
                ? `Refresh found no new values in ${query.name}.`
                : `Refresh found new values for ${changedCount} ${changedCount === 1 ? "dimension" : "dimensions"} in ${query.name}. Save to use them.`}
            </Callout>
          )}
          {selected ? (
            <>
              <Flex align="center" justify="between" gap="3">
                <Heading as="h3" size="md" mb="0">
                  {selected.column}
                </Heading>
                {selected.dirty && (
                  <Link
                    onClick={() =>
                      setDrafts((current) => ({
                        ...current,
                        [selected.dimension]: null,
                      }))
                    }
                  >
                    Discard Changes
                  </Link>
                )}
              </Flex>
              {fits.get(selected.dimension) === false && (
                <HelperText status="warning">
                  {getOverLimitText(selected.column, nVariations)}
                </HelperText>
              )}
              <ValuesEditor
                key={selected.dimension}
                entry={selected.entry}
                traffic={selected.traffic}
                draft={selected.draft}
                setDraft={(draft) =>
                  setDrafts((current) => ({
                    ...current,
                    [selected.dimension]: draft,
                  }))
                }
                disabled={refreshing}
              />
            </>
          ) : (
            <Text color="text-low">
              No post-stratified dimensions in {query.name} have values.
            </Text>
          )}
        </Flex>
      </Flex>
    </ModalStandard>
  );
}
