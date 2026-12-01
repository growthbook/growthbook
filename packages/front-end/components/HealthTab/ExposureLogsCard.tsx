import { useCallback, useEffect, useMemo, useRef } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { isEqual } from "lodash";
import { Trans, useLingui } from "@lingui/react/macro";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import {
  isManagedWarehouse,
  isManagedWarehousePendingQueryError,
  isManagedWarehouseUnavailable,
  resolveAnalysisIdentifierType,
  truncateString,
} from "shared/util";
import type {
  ExperimentExposureRecord,
  ExplorationDateRange,
} from "shared/validators";
import { getLatestPhaseVariations } from "shared/experiments";
import { MULTIPLE_EXPOSURES_ROW_FILTER_ID } from "shared/constants";
import type { RowFilter } from "shared/types/fact-table";
import { useDefinitions } from "@/services/DefinitionsContext";
import { getIdentifierDisplayName } from "@/services/experiments";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import Callout from "@/ui/Callout";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import VariationLabel from "@/ui/VariationLabel";
import ManagedWarehouseNoEventsCallout from "@/components/ManagedWarehouse/ManagedWarehouseNoEventsCallout";
import RecordsPanel from "@/components/Diagnostics/RecordsPanel";
import useRecordsQuery from "@/components/Diagnostics/useRecordsQuery";
import { formatTimestamp } from "@/components/Diagnostics/format";
import RecordDetail from "@/components/Diagnostics/RecordDetail";
import { flattenRecord, RecordsColumn } from "@/components/Diagnostics/types";
import type {
  ColumnTopValue,
  FilterColumnSource,
} from "@/components/FactTables/rowFilterUtils";
import { hasHealthData } from "./constants";
import {
  entirePhaseRange,
  getPhaseBounds,
  phaseLast24Hours,
  rangeExceedsPhase,
} from "./exposurePhaseRange";

interface ExposuresResponse {
  records: ExperimentExposureRecord[];
  dimensions: string[];
  extraColumns: string[];
  truncated: boolean;
  valuesTruncated?: boolean;
  sql?: string;
  error?: string;
  cached?: boolean;
  ranAt?: string;
  startDate?: string;
  endDate?: string;
  noCachedResult?: boolean;
}

const MULTIPLE_EXPOSURES_FILTER: RowFilter = {
  operator: "saved_filter",
  values: [MULTIPLE_EXPOSURES_ROW_FILTER_ID],
};

function isMultipleExposuresFilter(filter: RowFilter): boolean {
  return (
    filter.operator === "saved_filter" &&
    filter.values?.[0] === MULTIPLE_EXPOSURES_ROW_FILTER_ID
  );
}

const VARIATION_COLUMN = "variation_id";
const TIMESTAMP_COLUMN = "timestamp";
const DEFAULT_USER_ID_COLUMN = "user_id";

function Empty() {
  return (
    <Text size="sm" color="text-low">
      —
    </Text>
  );
}

function IdCell({ value }: { value?: string | null }) {
  if (!value) return <Empty />;
  return (
    <Text size="sm" mono title={value}>
      {truncateString(value, 24)}
    </Text>
  );
}

export interface Props {
  experiment: ExperimentInterfaceStringDates;
  isTabActive: boolean;
  /** The phase selected on the Health tab, so the log compiles the exposure
   * query for the same phase the snapshot cards show. */
  phase: number;
  /** Bumped each time another card asks to see the multiply-exposed units. */
  multipleExposuresRequest?: number;
}

export function useCanRunExposureLogs(
  experiment: ExperimentInterfaceStringDates,
): boolean {
  const { getDatasourceById } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();

  const datasource = getDatasourceById(experiment.datasource);
  const exposureQuery = datasource?.settings?.queries?.exposure?.find(
    (e) => e.id === experiment.exposureQueryId,
  );

  return (
    !!datasource &&
    hasHealthData(datasource) &&
    !isManagedWarehouseUnavailable(datasource) &&
    !!exposureQuery &&
    permissionsUtil.canRunHealthQueries(datasource)
  );
}

export default function ExposureLogsCard({
  experiment,
  isTabActive,
  phase,
  multipleExposuresRequest = 0,
}: Props) {
  const { t } = useLingui();
  const { getDatasourceById } = useDefinitions();
  const canRun = useCanRunExposureLogs(experiment);

  const datasource = getDatasourceById(experiment.datasource);
  const exposureQuery = datasource?.settings?.queries?.exposure?.find(
    (e) => e.id === experiment.exposureQueryId,
  );
  const dimensions = useMemo(
    () => exposureQuery?.dimensions ?? [],
    [exposureQuery?.dimensions],
  );
  const unitIdColumn =
    resolveAnalysisIdentifierType(
      exposureQuery,
      experiment.exposureQueryIdentifierType,
    ) || DEFAULT_USER_ID_COLUMN;
  const subUnitIdColumn =
    (experiment.isClusterExperiment && experiment.clusterSubUnitIdentifier) ||
    null;

  // GrowthBook owns the compute for a managed warehouse, so results can be
  // fetched on sight. A customer's warehouse bills them per query, so it waits
  // for an explicit Refresh.
  const autoRun = !!datasource && isManagedWarehouse(datasource);

  const phaseObj = experiment.phases[phase];
  const phaseBounds = useMemo(() => getPhaseBounds(phaseObj), [phaseObj]);
  // Once the phase has stopped, "now" is the wrong anchor for a lookback.
  const defaultDateRange = useMemo(
    () => phaseLast24Hours(phaseBounds),
    [phaseBounds],
  );

  const query = useRecordsQuery<ExperimentExposureRecord, ExposuresResponse>({
    endpoint: `/experiment/${experiment.id}/exposures`,
    canRun,
    autoRun,
    isActive: isTabActive,
    defaultDateRange,
    selectRows: (data) => data.records,
    selectMeta: (data) => ({
      truncated: data.truncated,
      valuesTruncated: data.valuesTruncated,
      ranAt: data.ranAt,
      window:
        data.startDate && data.endDate
          ? { startDate: data.startDate, endDate: data.endDate }
          : null,
    }),
    selectNoCachedResult: (data) => data.noCachedResult === true,
    // Which units qualify depends on the whole window, so a shorter one has to
    // be checked by the warehouse.
    canNarrowTimeframe: (filters) => !filters.some(isMultipleExposuresFilter),
    buildParams: ({
      startDate,
      endDate,
      rollingWindow,
      rowFilters,
      cache,
    }) => ({
      startDate,
      endDate,
      rollingWindow,
      rowFilters,
      phase,
      cache,
    }),
  });
  const multipleExposuresOnly = (query.appliedRowFilters ?? []).some(
    isMultipleExposuresFilter,
  );

  // The check counts over the whole phase, so a shorter window would miss
  // units whose conflicting exposures are further apart.
  const containerRef = useRef<HTMLDivElement>(null);
  const handledRequest = useRef(multipleExposuresRequest);
  const scrolledRequest = useRef(multipleExposuresRequest);
  useEffect(() => {
    if (multipleExposuresRequest === handledRequest.current) return;
    if (multipleExposuresRequest !== scrolledRequest.current) {
      scrolledRequest.current = multipleExposuresRequest;
      containerRef.current?.scrollIntoView({ behavior: "smooth" });
    }
    // A running query would swallow the request; this re-runs once it lands.
    if (query.isRefreshing) return;
    handledRequest.current = multipleExposuresRequest;
    query.applyControls({
      rowFilters: query.rowFilters.some(isMultipleExposuresFilter)
        ? query.rowFilters
        : [...query.rowFilters, MULTIPLE_EXPOSURES_FILTER],
      dateRange: entirePhaseRange(phaseBounds) ?? undefined,
      run: true,
    });
  }, [multipleExposuresRequest, query, phaseBounds]);

  // Indexed off the latest phase so the number matches the traffic card legend.
  // The warehouse returns v.key when variation keys are configured, and the
  // positional index otherwise.
  const variationsById = useMemo(() => {
    const byId = new Map<string, { index: number; name: string }>();
    getLatestPhaseVariations(experiment).forEach((v) => {
      byId.set(v.key || String(v.index), { index: v.index, name: v.name });
    });
    return byId;
  }, [experiment]);

  const columns: RecordsColumn<ExperimentExposureRecord>[] = useMemo(
    () => [
      {
        key: "timestamp",
        header: t`Timestamp`,
        render: (r) => (
          <Text size="sm" mono>
            {formatTimestamp(r.timestamp)}
          </Text>
        ),
      },
      {
        key: "unitId",
        header: getIdentifierDisplayName(unitIdColumn),
        render: (r) => <IdCell value={r.unitId} />,
      },
      ...(subUnitIdColumn
        ? [
            {
              key: "subUnitId",
              header: getIdentifierDisplayName(subUnitIdColumn),
              render: (r: ExperimentExposureRecord) => (
                <IdCell value={r.subUnitId} />
              ),
            },
          ]
        : []),
      {
        key: "variationId",
        header: t`Variation`,
        render: (r) => {
          // An id the experiment no longer defines is shown raw, so it is not
          // mistaken for a real variation.
          const variation = variationsById.get(r.variationId);
          return variation ? (
            <VariationLabel
              number={variation.index}
              name={variation.name}
              size="sm"
            />
          ) : (
            <Text size="sm" mono>
              {r.variationId}
            </Text>
          );
        },
      },
      ...dimensions.map((dim) => ({
        key: dim,
        header: dim,
        render: (r: ExperimentExposureRecord) =>
          r.dimensions[dim] ? <>{r.dimensions[dim]}</> : <Empty />,
      })),
    ],
    [dimensions, variationsById, subUnitIdColumn, unitIdColumn, t],
  );

  // A filter names the warehouse column, because that is what the query has to
  // emit; the panel shows the friendlier column header instead.
  const getFilterValue = useCallback(
    (row: ExperimentExposureRecord, column: string) => {
      if (column === TIMESTAMP_COLUMN) return row.timestamp;
      if (column === unitIdColumn) return row.unitId;
      if (column === subUnitIdColumn) return row.subUnitId ?? null;
      if (column === VARIATION_COLUMN) return row.variationId;
      return row.dimensions[column];
    },
    [unitIdColumn, subUnitIdColumn],
  );

  const getSearchText = useCallback(
    (row: ExperimentExposureRecord) =>
      [
        row.timestamp,
        formatTimestamp(row.timestamp),
        row.unitId ?? "",
        row.subUnitId ?? "",
        row.variationId,
        variationsById.get(row.variationId)?.name ?? "",
        ...Object.values(row.dimensions).map((v) => v ?? ""),
      ].join(" "),
    [variationsById],
  );

  // Dimension values aren't enumerable up front, so offer the ones this buffer
  // actually holds — the same values the table is showing.
  const columnSource: FilterColumnSource = useMemo(() => {
    const columnLabels: [string, string][] = [
      [unitIdColumn, unitIdColumn],
      ...(subUnitIdColumn
        ? [[subUnitIdColumn, subUnitIdColumn] as [string, string]]
        : []),
      [VARIATION_COLUMN, t`Variation`],
      ...dimensions.map((d): [string, string] => [d, d]),
    ];

    const topValues = new Map<string, ColumnTopValue[]>();
    topValues.set(
      VARIATION_COLUMN,
      getLatestPhaseVariations(experiment).map((v) => {
        const index = v.index;
        return {
          label: v.name ? `${index}: ${v.name}` : t`Variation ${index}`,
          value: v.key || String(index),
        };
      }),
    );
    for (const dim of dimensions) {
      const seen = new Set<string>();
      for (const row of query.rows) {
        const value = row.dimensions[dim];
        if (value) seen.add(value);
      }
      topValues.set(dim, Array.from(seen).sort());
    }

    return {
      columns: columnLabels.map(([value, label]) => ({ label, value })),
      savedFilters: [
        {
          id: MULTIPLE_EXPOSURES_ROW_FILTER_ID,
          name: subUnitIdColumn
            ? t`Subunit multiple exposures in timeframe`
            : t`Multiple exposures in timeframe`,
        },
      ],
      savedFiltersLabel: t`Health checks`,
      getColumnInfo: (column) => ({
        // Every value is coerced to a string by shapeExposureRows, so the
        // string operator set is the honest one to offer.
        datatype: column ? "string" : "",
        topValues: (column && topValues.get(column)) || [],
      }),
    };
  }, [dimensions, experiment, query.rows, unitIdColumn, subUnitIdColumn, t]);

  // Keyed by identifier type to match the column headers
  const renderDetail = useCallback(
    (row: ExperimentExposureRecord) => (
      <RecordDetail
        title={t`Full exposure record`}
        fields={flattenRecord(
          {
            [TIMESTAMP_COLUMN]: row.timestamp,
            [unitIdColumn]: row.unitId,
            ...(subUnitIdColumn
              ? { [subUnitIdColumn]: row.subUnitId ?? null }
              : {}),
            [VARIATION_COLUMN]: row.variationId,
            dimensions: row.dimensions,
            extra: row.extra,
          },
          { flattenKeys: ["dimensions", "extra"] },
        )}
      />
    ),
    [unitIdColumn, subUnitIdColumn, t],
  );

  if (!canRun) return null;

  // The managed warehouse reports "still provisioning / no events yet" as a
  // query error; that deserves the onboarding callout, not a red error.
  const queryError = query.data?.error;
  const errorNote = isManagedWarehousePendingQueryError(queryError) ? (
    <ManagedWarehouseNoEventsCallout />
  ) : queryError ? (
    <Callout status="warning" size="sm">
      {queryError}
    </Callout>
  ) : null;

  // Rows outside the phase are shown as asked for, but with more than one
  // phase they may belong to a different one, so offer ranges closer to it.
  // The picker rounds custom ranges to whole days, so a reset can still be
  // flagged; a link is only offered when it would change the range.
  const entirePhase = entirePhaseRange(phaseBounds);
  const lastDayReset: ExplorationDateRange | null = !isEqual(
    defaultDateRange,
    query.dateRange,
  )
    ? defaultDateRange
    : null;
  const entirePhaseReset: ExplorationDateRange | null =
    entirePhase !== null && !isEqual(entirePhase, query.dateRange)
      ? entirePhase
      : null;
  const resetTo = (range: ExplorationDateRange) => () =>
    query.applyControls({ dateRange: range });
  const phaseNote =
    experiment.phases.length > 1 &&
    rangeExceedsPhase(query.dateRange, phaseBounds) ? (
      <Callout status="warning" size="sm">
        <Trans>
          Selected date range exceeds phase date range and may include exposures
          from other phases.
        </Trans>
        {lastDayReset && entirePhaseReset ? (
          <>
            {" "}
            <Trans>
              Reset to the{" "}
              <Link onClick={resetTo(lastDayReset)}>
                last 24 hours of the selected phase
              </Link>{" "}
              or the{" "}
              <Link onClick={resetTo(entirePhaseReset)}>
                entire selected phase length
              </Link>
              .
            </Trans>
          </>
        ) : lastDayReset ? (
          <>
            {" "}
            <Trans>
              Reset to the{" "}
              <Link onClick={resetTo(lastDayReset)}>
                last 24 hours of the selected phase
              </Link>
              .
            </Trans>
          </>
        ) : entirePhaseReset ? (
          <>
            {" "}
            <Trans>
              Reset to the{" "}
              <Link onClick={resetTo(entirePhaseReset)}>
                entire selected phase length
              </Link>
              .
            </Trans>
          </>
        ) : null}
      </Callout>
    ) : null;

  const warning =
    errorNote || phaseNote ? (
      <Flex direction="column" gap="2">
        {errorNote}
        {phaseNote}
      </Flex>
    ) : null;

  return (
    <Box ref={containerRef} style={{ scrollMarginTop: "100px" }}>
      <RecordsPanel
        title={t`Exposure Logs`}
        query={query}
        columns={columns}
        getRowId={(r, i) =>
          `${r.timestamp}-${r.unitId ?? ""}-${r.subUnitId ?? ""}-${r.variationId}-${i}`
        }
        getSearchText={getSearchText}
        getFilterValue={getFilterValue}
        columnSource={columnSource}
        truncatedMessage={
          multipleExposuresOnly
            ? subUnitIdColumn
              ? t`Row limit exceeded. Only some of the subunits with multiple exposures are shown. Add a filter to narrow the results.`
              : t`Row limit exceeded. Only some of the units with multiple exposures are shown. Add a filter to narrow the results.`
            : undefined
        }
        renderDetail={renderDetail}
        searchPlaceholder={t`Search exposures...`}
        emptyMessage={t`No exposures found for this time range.`}
        idleMessage={t`No recent results. Click Refresh to load exposure records.`}
        warning={warning}
      />
    </Box>
  );
}
