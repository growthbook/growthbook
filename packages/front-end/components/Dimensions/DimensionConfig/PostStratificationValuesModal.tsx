import { ReactNode, useRef, useState } from "react";
import clsx from "clsx";
import { Flex } from "@radix-ui/themes";
import { PiArrowClockwise, PiWarningFill } from "react-icons/pi";
import { ago, datetime } from "shared/dates";
import { MAX_PRECOMPUTED_DIMENSION_CELLS } from "shared/experiments";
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
import { CellUsageBar, CellUsageText } from "./CellUsage";
import { getPostStratificationBudget } from "./dimensionConfigRows";
import ValuesEditor, {
  getValuesState,
  getValuesUpdate,
  ValuesDraft,
  ValuesRefreshCallouts,
} from "./ValuesEditor";
import {
  getRefreshResultText,
  NO_REFRESH_PERMISSION,
  refreshTurnsOnPrecompute,
  useValuesRefresh,
} from "./useValuesRefresh";
import IdentifierTypeBadges, {
  MAX_SUBHEADER_IDENTIFIER_TYPES,
} from "./IdentifierTypeBadges";
import styles from "./PostStratificationValuesModal.module.scss";

const MODE_LABELS = { topValues: "Top Values", custom: "Custom List" };

type Props = {
  datasource: DataSourceInterfaceWithParams;
  query: ExposureQuery;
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

  const refreshReason = canRefresh ? null : NO_REFRESH_PERMISSION;
  const withRefreshReason = (control: ReactNode) => (
    <Tooltip content={refreshReason} enabled={!!refreshReason}>
      <Flex display="inline-flex" tabIndex={refreshReason ? 0 : undefined}>
        {control}
      </Flex>
    </Tooltip>
  );
  const editedText = edited.length
    ? `${edited.length} ${edited.length === 1 ? "dimension" : "dimensions"} edited`
    : null;
  const hasRefreshedValues = !!pendingRun?.changedDimensions.length;
  const unsavedText = !hasRefreshedValues
    ? editedText
    : editedText
      ? `${editedText}, values refreshed`
      : "Values refreshed";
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
        unsavedText ? <Text color="text-low">{unsavedText}</Text> : undefined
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
          <Flex direction="column" gap="1" pl="2">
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
                withRefreshReason(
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
                withRefreshReason(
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
