import { ReactNode, useRef, useState } from "react";
import { Flex } from "@radix-ui/themes";
import { PiArrowClockwise, PiClock, PiListBullets } from "react-icons/pi";
import { ago, datetime } from "shared/dates";
import { DIMENSION_VALUES_LOOKBACK_DAYS } from "shared/experiments";
import { DimensionValuesEntry, DimensionValuesQuery } from "shared/validators";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import EmptyStateMessage from "@/components/EmptyStateMessage";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Link from "@/ui/Link";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import ConfirmDialog from "@/ui/ConfirmDialog";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import IdentifierTypeBadges, {
  MAX_SUBHEADER_IDENTIFIER_TYPES,
} from "./IdentifierTypeBadges";
import styles from "./EditValuesModal.module.scss";
import ValuesEditor, {
  getValuesState,
  getValuesUpdate,
  ValuesDraft,
} from "./ValuesEditor";
import { useValuesRefresh } from "./useValuesRefresh";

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
  const refresh = useValuesRefresh({ datasourceId, query, mutate });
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

  const [draft, setDraft] = useState<ValuesDraft>(null);
  // The empty state only opens the modal; once left, both modes stay shown
  const [leftEmptyState, setLeftEmptyState] = useState(false);
  const [confirmingClose, setConfirmingClose] = useState(false);
  // Lets the modal close after a save without asking to discard
  const saved = useRef(false);

  const { run, refreshing, refreshFinished, unsavedRun } = refresh;
  // Without permission to save the refresh, edits save without it
  const pendingRun = canSaveRun ? unsavedRun : null;
  const traffic = pendingRun ? entry.pendingTraffic : entry.traffic;
  const updated = pendingRun?.runStarted ?? query.lastUpdated;
  const { mode, selected, topValues, dirty, invalid, noTopValues } =
    getValuesState(entry, draft, traffic);

  const changedCount = pendingRun?.changedDimensions.length ?? 0;
  // Nothing to choose from yet, so the first step is getting values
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
      subheader={
        <Flex as="span" align="center" gap="2" wrap="wrap">
          <span>{query.name}</span>
          <IdentifierTypeBadges
            types={query.identifierTypes}
            max={MAX_SUBHEADER_IDENTIFIER_TYPES}
            explain
          />
        </Flex>
      }
      trackingEventModalType="edit-dimension-values"
      cta="Save"
      ctaEnabled={!refreshing && (dirty ? !invalid : !!pendingRun)}
      close={() => {
        // An empty custom list can't be saved, so it isn't worth keeping
        const unsaved = dirty && !invalid;
        if (unsaved && !saved.current) setConfirmingClose(true);
        else close();
      }}
      submit={
        empty
          ? undefined
          : async () => {
              if (!dirty && !pendingRun) return;
              await apiCall(`/datasource/${datasourceId}/dimension-values`, {
                method: "PUT",
                body: JSON.stringify({
                  updates: [
                    getValuesUpdate({
                      source: query.source,
                      dimension: entry.dimension,
                      mode,
                      selected,
                      run: pendingRun?.id ?? null,
                    }),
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
        {refresh.error && <Callout status="error">{refresh.error}</Callout>}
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
                  onClick={refresh.start}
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
                    onClick={refresh.cancel}
                  >
                    Cancel refresh
                  </Button>,
                )
              ) : (
                <Link
                  onClick={() => {
                    setLeftEmptyState(true);
                    setDraft({ mode: "custom", selected, added: [] });
                  }}
                >
                  Skip and Add Manually
                </Link>
              )}
            </Flex>
          </Flex>
        ) : (
          <ValuesEditor
            entry={entry}
            traffic={traffic}
            draft={draft}
            setDraft={setDraft}
            disabled={refreshing}
            actions={
              <Flex align="center" gap="3">
                {updated && <UpdatedAgo updated={updated} />}
                {withRefreshReason(
                  <Button
                    variant="outline"
                    size="sm"
                    icon={<PiArrowClockwise />}
                    disabled={refreshing || !canRefresh}
                    onClick={refresh.start}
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
                      onClick={refresh.cancel}
                    >
                      Cancel refresh
                    </Button>,
                  )}
              </Flex>
            }
            notice={
              pendingRun &&
              refreshResult && (
                <Callout
                  status="info"
                  dismissible
                  id={`dimension-values-refresh-${pendingRun.id}`}
                >
                  {refreshResult}
                </Callout>
              )
            }
          />
        )}
      </Flex>
    </ModalStandard>
  );
}

function UpdatedAgo({ updated }: { updated: string | Date }) {
  return (
    <Tooltip content={`Updated ${datetime(updated)}`}>
      <Flex display="inline-flex" align="center" gap="1" tabIndex={0}>
        <Text size="sm" color="text-low">
          <PiClock aria-label="Updated" />
        </Text>
        <Text size="sm" color="text-low">
          {ago(updated)}
        </Text>
      </Flex>
    </Tooltip>
  );
}
