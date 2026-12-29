import { useState } from "react";
import clsx from "clsx";
import { cloneDeep } from "lodash";
import { Flex } from "@radix-ui/themes";
import { PiWarningFill } from "react-icons/pi";
import { ago, datetime } from "shared/dates";
import {
  getColumnsWithValues,
  getExperimentDimensionKey,
  MAX_PRECOMPUTED_DIMENSION_CELLS,
  setDimensionValues,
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
import Callout from "@/ui/Callout";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import { CellUsageBar, CellUsageText } from "./CellUsage";
import {
  getListAfterValuesSave,
  getPostStratificationBudget,
} from "./dimensionConfigRows";
import ValuesEditor, {
  getValuesState,
  getValuesUpdate,
  ValuesDraft,
  ValuesRefreshCallouts,
} from "./ValuesEditor";
import {
  getRefreshResultText,
  refreshTurnsOnPrecompute,
  useValuesRefresh,
} from "./useValuesRefresh";
import useDiscardConfirm from "./useDiscardConfirm";
import ValuesRefreshButton from "./ValuesRefreshButton";
import IdentifierTypeBadges, {
  MAX_SUBHEADER_IDENTIFIER_TYPES,
} from "./IdentifierTypeBadges";
import styles from "./PostStratificationValuesModal.module.scss";

const MODE_LABELS = { topValues: "Top Values", custom: "Custom List" };

type Props = {
  datasource: DataSourceInterfaceWithParams;
  query: ExposureQuery;
  list: string[];
  // Whether the list has unsaved changes on the page
  listEdited: boolean;
  // A dimension without values to open on
  adding: string | null;
  // The list to show once added dimensions have values
  onListChange: (list: string[]) => void;
  nVariations: number;
  close: () => void;
};

export function getOverLimitText(names: string, nVariations: number) {
  return `Over the ${MAX_PRECOMPUTED_DIMENSION_CELLS.toLocaleString()}-cell limit for ${nVariations}-variation experiments, so ${names} won't be used for them.`;
}

export default function PostStratificationValuesModal(props: Props) {
  const { datasource, query, adding, close } = props;
  const { data, error, mutate } = useApi<GetDimensionValuesResponse>(
    `/datasource/${datasource.id}/dimension-values?query=${encodeURIComponent(query.id)}`,
    {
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
        header={adding ? "Add Values" : "Edit Values"}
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
  listEdited,
  adding,
  onListChange,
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
  const [selectedKey, setSelectedKey] = useState<string | null>(adding);

  const canSaveRun =
    !refreshTurnsOnPrecompute(
      datasource.settings,
      query,
      valuesQuery.latestRun,
    ) || permissionsUtil.canUpdateDataSourceSettings(datasource);
  const canRefresh = permissionsUtil.canRunHealthQueries(datasource);

  const { refreshing, unsavedRun } = refresh;
  // Without permission to save the refresh, edits save without it
  const pendingRun = canSaveRun ? unsavedRun : null;

  const withValues = getColumnsWithValues(query);
  // Saving a refresh also gives other dimensions their first values
  const added = (query.dimensions ?? [])
    .filter((column) => !withValues.has(column))
    .map(getExperimentDimensionKey)
    .filter(
      (key) => key === adding || pendingRun?.changedDimensions.includes(key),
    );
  const states = valuesQuery.dimensions.map((entry) => {
    const traffic = pendingRun ? entry.pendingTraffic : entry.traffic;
    const draft = drafts[entry.dimension] ?? null;
    return {
      dimension: entry.dimension,
      column: entry.column,
      entry,
      traffic,
      draft,
      ...getValuesState(entry, draft, traffic),
    };
  });
  const edited = states.filter((s) => s.dirty);

  const afterQuery = cloneDeep(query);
  if (pendingRun) {
    states
      .filter((s) => s.entry.mode === "topValues" && s.topValues.length)
      .forEach((s) =>
        setDimensionValues(
          afterQuery,
          s.column,
          s.topValues.map((v) => v.value),
          false,
        ),
      );
  }
  edited.forEach((s) =>
    setDimensionValues(
      afterQuery,
      s.column,
      s.valuesToSave,
      s.mode === "custom",
    ),
  );
  const withValuesAfter = getColumnsWithValues(afterQuery);
  const nextList = getListAfterValuesSave({
    settings: datasource.settings,
    previous: query,
    updated: afterQuery,
    editedList: listEdited ? list : null,
  });
  const after = getPostStratificationBudget(afterQuery, nextList, nVariations);
  const fits = new Map(after.rows.map((r) => [r.dimension, r.fits]));
  const overLimit = after.cells > MAX_PRECOMPUTED_DIMENSION_CELLS;

  const { exposureDimensionSettings, exposureDimensionSettingsConfirmed } =
    datasource.settings;
  // Until settings are saved, dimensions over the limit drop off the list
  const listFollowsLimit = !exposureDimensionSettingsConfirmed && !listEdited;
  const items = [
    ...new Set([
      ...nextList,
      ...list,
      ...added,
      ...edited.map((s) => s.dimension),
    ]),
  ].flatMap((dimension) => {
    const state = states.find((s) => s.dimension === dimension);
    if (!state) return [];
    const used = nextList.includes(dimension);
    return [
      {
        ...state,
        used,
        overLimit:
          fits.get(dimension) === false ||
          (listFollowsLimit && !used && withValuesAfter.has(state.column)),
        turnedOff:
          !used &&
          !!exposureDimensionSettingsConfirmed &&
          exposureDimensionSettings?.find((s) => s.dimension === dimension)
            ?.precompute === false,
      },
    ];
  });
  const invalid = edited.filter((i) => i.invalid);
  const { requestClose, markSaved, discardDialog } = useDiscardConfirm({
    // An empty custom list can't be saved, so it isn't worth keeping
    hasUnsavedChanges: edited.some((i) => !i.invalid),
    content: "Your changes to these values haven't been saved.",
    close,
  });

  const selected =
    items.find((i) => i.dimension === selectedKey) ?? items[0] ?? null;

  const editedText = edited.length
    ? `${edited.length} ${edited.length === 1 ? "dimension" : "dimensions"} edited`
    : null;
  const hasRefreshedValues = !!pendingRun?.changedDimensions.length;
  const refreshedText = editedText
    ? `${editedText}, values refreshed`
    : "Values refreshed";
  const unsavedText = hasRefreshedValues ? refreshedText : editedText;
  const updated = pendingRun?.runStarted ?? valuesQuery.lastUpdated;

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
      header={adding ? "Add Values" : "Edit Values"}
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
        unsavedText ? <Text color="text-low">{unsavedText}</Text> : undefined
      }
      close={requestClose}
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
        // The other way round, new values show before the query has them
        await mutateDefinitions();
        await mutate();
        if (listEdited) onListChange(nextList);
        markSaved();
      }}
    >
      {discardDialog}
      <Flex className={styles.body}>
        <nav className={styles.nav} aria-label="Post-stratified dimensions">
          <Flex direction="column" gap="1">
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
              <ValuesRefreshButton
                refresh={refresh}
                canRefresh={canRefresh}
                tooltip="Refresh values for all dimensions"
                radixVariant="ghost"
                minWidth={0}
              />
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
                  {item.used ? i + 1 : "—"}
                </Text>
                <Flex align="center" gap="2" minWidth="0">
                  <Text weight="medium" truncate>
                    {item.column}
                  </Text>
                  {item.overLimit && (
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
            <CellUsageBar
              cells={after.cells}
              overLimit={overLimit}
              label="Cells used"
            />
            <CellUsageText
              cells={after.cells}
              overLimit={overLimit}
              size="sm"
            />
            <Text size="sm" color="text-low">
              For {nVariations}-variation experiments
            </Text>
          </Flex>
        </nav>

        <Flex direction="column" gap="4" className={styles.pane}>
          <ValuesRefreshCallouts
            refresh={refresh}
            queryName={query.name}
            canSaveRun={canSaveRun}
          />
          {pendingRun && (
            <Callout
              status="info"
              size="sm"
              dismissible
              id={`dimension-values-refresh-${pendingRun.id}`}
            >
              {getRefreshResultText(pendingRun.changedDimensions, query.name)}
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
              {selected.turnedOff && (
                <Text color="text-low">
                  Not used for post-stratification, because its pre-compute is
                  off. You can select it on the page once it has values.
                </Text>
              )}
              {selected.overLimit && (
                <Callout status="warning" size="sm">
                  {getOverLimitText(selected.column, nVariations)}
                </Callout>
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
                headingActions={
                  selected.noTopValues && !refreshing ? (
                    <ValuesRefreshButton
                      refresh={refresh}
                      canRefresh={canRefresh}
                      cta="Get Top Values"
                    />
                  ) : null
                }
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
