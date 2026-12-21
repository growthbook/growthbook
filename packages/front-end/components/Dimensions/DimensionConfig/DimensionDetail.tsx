import { Fragment, useMemo, useState } from "react";
import { useRouter } from "next/router";
import { Box, Flex } from "@radix-ui/themes";
import { ago, datetime } from "shared/dates";
import {
  applyDimensionConfigChanges,
  getColumnsWithValues,
  getExperimentDimensionKey,
  parseDimensionId,
} from "shared/experiments";
import {
  getExposureQueryIdentifierTypes,
  isEventForwarderManaged,
} from "shared/util";
import { GetDimensionValuesResponse } from "shared/validators";
import {
  DataSourceInterfaceWithParams,
  ExposureQuery,
} from "shared/types/datasource";
import useApi from "@/hooks/useApi";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import { hasFileConfig } from "@/services/env";
import { useUser } from "@/services/UserContext";
import { datasourceHasWritablePipeline } from "@/services/experiments";
import PageHead from "@/components/Layout/PageHead";
import { EVENT_FORWARDER_MANAGED_TOOLTIP } from "@/components/Settings/EditDataSource/EventForwarderManaged";
import LoadingOverlay from "@/components/LoadingOverlay";
import LoadingSpinner from "@/components/LoadingSpinner";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import ConfirmDialog from "@/ui/ConfirmDialog";
import Frame from "@/ui/Frame";
import Switch from "@/ui/Switch";
import Heading from "@/ui/Heading";
import LabelWithHelp from "@/ui/LabelWithHelp";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import TruncatedText from "@/ui/TruncatedText";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import { getDimensionConfigRows } from "./dimensionConfigRows";
import {
  getExposureDimensionPrecomputeDisabledReason,
  getSeparateQueries,
  SeparateQueriesWarning,
} from "./EditPrecomputeModal";
import {
  PrecomputeUnavailableCallout,
  usePrecomputeAccess,
} from "./DimensionsList";
import EditValuesModal from "./EditValuesModal";
import IdentifierTypeBadges from "./IdentifierTypeBadges";
import SqlDimensionDetail from "./SqlDimensionDetail";

// Values shown per row before the rest collapse into "+N"
const VISIBLE_VALUES = 7;

export default function DimensionDetail({
  datasourceId,
  dimension,
}: {
  datasourceId: string;
  dimension: string;
}) {
  const { getDatasourceById, datasources, dimensions, ready, error } =
    useDefinitions();
  const datasource = getDatasourceById(datasourceId);
  const sqlDimension = dimensions.find(
    (d) => d.id === dimension && d.datasource === datasourceId,
  );
  const parsed = parseDimensionId(dimension);
  const column =
    parsed.kind === "experiment" && !parsed.precomputed ? parsed.column : null;
  const exposureQueries = datasource?.settings.queries?.exposure ?? [];
  const found =
    column !== null &&
    exposureQueries.some((q) => (q.dimensions ?? []).includes(column));

  const breadcrumb = [
    {
      display: "Dimensions",
      href: `/dimensions?datasource=${encodeURIComponent(datasourceId)}`,
    },
    { display: sqlDimension?.name ?? column ?? dimension },
  ];
  const showDatasource =
    datasources.filter((d) => d.properties?.dimensions).length > 1;

  if (!ready && !error) return <LoadingOverlay />;
  if (!error && datasource && sqlDimension) {
    return (
      <Box className="container-fluid pagecontents" p="3">
        <PageHead breadcrumb={breadcrumb} />
        <SqlDimensionDetail
          datasource={datasource}
          dimension={sqlDimension}
          showDatasource={showDatasource}
        />
      </Box>
    );
  }
  if (error || !datasource || !found || column === null) {
    return (
      <Box className="container-fluid pagecontents" p="3">
        <PageHead breadcrumb={breadcrumb} />
        <Callout status={error ? "error" : "warning"}>
          {error
            ? "There was an error loading this dimension."
            : "This dimension doesn't exist on this Data Source."}{" "}
          <Link href="/dimensions">Back to Dimensions</Link>
        </Callout>
      </Box>
    );
  }

  return (
    <Box className="container-fluid pagecontents" p="3">
      <PageHead breadcrumb={breadcrumb} />
      <DimensionDetailContent
        datasource={datasource}
        dimension={dimension}
        column={column}
        showDatasource={showDatasource}
      />
    </Box>
  );
}

function DimensionDetailContent({
  datasource,
  dimension,
  column,
  showDatasource,
}: {
  datasource: DataSourceInterfaceWithParams;
  dimension: string;
  column: string;
  showDatasource: boolean;
}) {
  const permissionsUtil = usePermissionsUtil();
  const { data, error, mutate } = useApi<GetDimensionValuesResponse>(
    `/datasource/${datasource.id}/dimension-values?dimension=${encodeURIComponent(dimension)}`,
    {
      // Keeps "Refreshing…" current while a values run is going
      refreshInterval: (latest) =>
        latest?.queries.some((q) => q.latestRun?.status === "running")
          ? 3000
          : 0,
    },
  );
  const router = useRouter();
  // Other pages link to a query's Edit Values with ?query=
  const [editingQueryId, setEditingQueryId] = useState<string | null>(() =>
    typeof router.query.query === "string" ? router.query.query : null,
  );

  const exposureQueries = datasource.settings.queries?.exposure ?? [];
  const queriesWithColumn = exposureQueries.filter((q) =>
    (q.dimensions ?? []).includes(column),
  );
  const queriesWithoutColumn = exposureQueries.filter(
    (q) => !(q.dimensions ?? []).includes(column),
  );
  // First values turn pre-compute on for a column with no setting yet, which
  // changes the Data Source's settings
  const turnsOnPrecompute = (query: ExposureQuery) =>
    !!datasource.settings.exposureDimensionSettingsConfirmed &&
    !getColumnsWithValues(query).has(column) &&
    !datasource.settings.exposureDimensionSettings?.some(
      (s) => s.dimension === dimension,
    );
  const getEditReason = (q: ExposureQuery): string | null =>
    hasFileConfig()
      ? "Data Sources are managed by config.yml."
      : isEventForwarderManaged(q)
        ? EVENT_FORWARDER_MANAGED_TOOLTIP
        : !permissionsUtil.canUpdateExposureQuery(q, datasource)
          ? "You don't have permission to edit this assignment query."
          : turnsOnPrecompute(q) &&
              !permissionsUtil.canUpdateDataSourceSettings(datasource)
            ? `Adding ${column}'s first values in ${q.name} turns pre-compute on, which needs permission to edit this Data Source's settings.`
            : null;
  const editing = data?.queries.find((q) => q.source.id === editingQueryId);
  const editingEntry = editing?.dimensions.find(
    (d) => d.dimension === dimension,
  );
  // Saving a refresh fills every Top Values column it covers, so a column with
  // no setting can be turned on even when another column is edited
  const editingQuery = exposureQueries.find((q) => q.id === editingQueryId);
  const runTurnsOnPrecompute =
    !!editingQuery &&
    !!datasource.settings.exposureDimensionSettingsConfirmed &&
    (editingQuery.dimensions ?? []).some(
      (c) =>
        editing?.latestRun?.changedDimensions.includes(
          getExperimentDimensionKey(c),
        ) &&
        !getColumnsWithValues(editingQuery).has(c) &&
        !datasource.settings.exposureDimensionSettings?.some(
          (s) => s.dimension === getExperimentDimensionKey(c),
        ),
    );

  return (
    <Flex direction="column" gap="4">
      {editing &&
        editingEntry &&
        editingQuery &&
        !getEditReason(editingQuery) && (
          <EditValuesModal
            datasourceId={datasource.id}
            query={editing}
            entry={editingEntry}
            canSaveRun={
              !runTurnsOnPrecompute ||
              permissionsUtil.canUpdateDataSourceSettings(datasource)
            }
            canRefresh={permissionsUtil.canRunHealthQueries(datasource)}
            mutate={mutate}
            close={() => setEditingQueryId(null)}
          />
        )}

      <Flex direction="column" gap="1">
        <Heading as="h1" size="xl">
          {column}
        </Heading>
        {showDatasource && <Text color="text-low">{datasource.name}</Text>}
      </Flex>

      <PrecomputeSetting
        datasource={datasource}
        dimension={dimension}
        column={column}
      />

      <Flex direction="column" gap="2">
        <Heading as="h2" size="md" mb="0">
          Identifier Types
        </Heading>
        <Text color="text-low">Values are stored per assignment query.</Text>
      </Flex>

      {error ? (
        <Callout status="error">
          There was an error loading this dimension&apos;s values.
        </Callout>
      ) : (
        <Table variant="list" stickyHeader={false} roundedCorners>
          <TableHeader>
            <TableRow>
              <TableColumnHeader>Identifier types</TableColumnHeader>
              <TableColumnHeader>Assignment query</TableColumnHeader>
              <TableColumnHeader>
                <LabelWithHelp
                  label="Values"
                  help="Top values from the assignment query's recent traffic, or a custom list."
                />
              </TableColumnHeader>
              <TableColumnHeader>Last updated</TableColumnHeader>
              <TableColumnHeader />
            </TableRow>
          </TableHeader>
          <TableBody>
            {queriesWithColumn.map((q) => {
              const values = data?.queries.find((v) => v.source.id === q.id);
              const entry = values?.dimensions.find(
                (d) => d.dimension === dimension,
              );
              const editReason = getEditReason(q);
              return (
                <TableRow key={q.id}>
                  <TableCell>
                    <IdentifierTypeBadges
                      types={getExposureQueryIdentifierTypes(q)}
                    />
                  </TableCell>
                  <TableCell>
                    <TruncatedText text={q.name} maxWidth={280} />
                  </TableCell>
                  <TableCell>
                    {!data ? (
                      <LoadingSpinner />
                    ) : entry?.values.length ? (
                      <ValueBadges values={entry.values} />
                    ) : (
                      <Text color="text-low">No values yet</Text>
                    )}
                  </TableCell>
                  <TableCell>
                    {values?.lastUpdated ? (
                      <Tooltip content={datetime(values.lastUpdated)}>
                        <Flex display="inline-flex" tabIndex={0}>
                          <Text color="text-low">
                            {ago(values.lastUpdated)}
                          </Text>
                        </Flex>
                      </Tooltip>
                    ) : data ? (
                      <Text color="text-low">—</Text>
                    ) : null}
                  </TableCell>
                  <TableCell justify="end">
                    <Tooltip content={editReason} enabled={!!editReason}>
                      <Flex
                        display="inline-flex"
                        tabIndex={editReason ? 0 : undefined}
                      >
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={!!editReason || !entry}
                          onClick={() => setEditingQueryId(q.id)}
                          aria-label={`Edit values for ${q.name}`}
                        >
                          Edit
                        </Button>
                      </Flex>
                    </Tooltip>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {queriesWithoutColumn.length > 0 && (
        <Text color="text-low">
          Not available in{" "}
          {queriesWithoutColumn.map((q, i) => (
            <Fragment key={q.id}>
              {i === 0
                ? ""
                : i === queriesWithoutColumn.length - 1
                  ? queriesWithoutColumn.length > 2
                    ? ", and "
                    : " and "
                  : ", "}
              <Text weight="semibold" color="text-high">
                {q.name}
              </Text>{" "}
              ({getExposureQueryIdentifierTypes(q).join(", ")})
            </Fragment>
          ))}{" "}
          because {queriesWithoutColumn.length === 1 ? "it has" : "they have"}{" "}
          no {column} column.
        </Text>
      )}
    </Flex>
  );
}

function ValueBadges({ values }: { values: string[] }) {
  const hidden = values.slice(VISIBLE_VALUES);
  return (
    <Flex gap="1" wrap="wrap">
      {values.slice(0, VISIBLE_VALUES).map((v) => (
        <Badge key={v} label={v} color="gray" variant="soft" radius="small" />
      ))}
      {hidden.length > 0 && (
        <Tooltip content={hidden.join(", ")}>
          <Badge
            label={`+${hidden.length}`}
            color="gray"
            variant="outline"
            radius="small"
            tabIndex={0}
          />
        </Tooltip>
      )}
    </Flex>
  );
}

function PrecomputeSetting({
  datasource,
  dimension,
  column,
}: {
  datasource: DataSourceInterfaceWithParams;
  dimension: string;
  column: string;
}) {
  const { apiCall } = useAuth();
  const { dimensions, mutateDefinitions } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const { hasCommercialFeature } = useUser();
  const {
    hasPrecomputeFeature,
    precomputeOffForOrg,
    canEditExposureDimensions,
  } = usePrecomputeAccess(datasource);
  // The pre-compute value waiting on the user's confirmation
  const [pending, setPending] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const row = useMemo(
    () =>
      getDimensionConfigRows({
        settings: datasource.settings,
        dimensions: dimensions.filter((d) => d.datasource === datasource.id),
      }).find((r) => r.dimension === dimension),
    [datasource.settings, datasource.id, dimensions, dimension],
  );
  if (!row) return null;

  const hasPipeline = datasourceHasWritablePipeline(
    datasource,
    hasCommercialFeature("pipeline-mode"),
  );
  // Without it, only the assignment queries with values pre-compute a column
  const hasIncrementalRefresh =
    hasPipeline && datasource.settings.pipelineSettings?.mode === "incremental";
  // Post-stratified without the flag, so pre-computed regardless
  const locked =
    row.postStratifiedExposureQueryIds.length > 0 && !row.precompute;
  const disabledReason = locked
    ? "Used for post-stratification, which pre-computes it."
    : getExposureDimensionPrecomputeDisabledReason({
        row,
        checked: row.precompute,
        datasource,
        canEditExposureDimensions,
        canUpdateExposureQuery: permissionsUtil.canUpdateExposureQuery,
        hasPipeline,
        hasPipelineFeature: hasCommercialFeature("pipeline-mode"),
      });

  const separateQueries = (
    dimensionSettings: { dimension: string; precompute: boolean }[],
  ) =>
    hasIncrementalRefresh
      ? getSeparateQueries({
          rows: getDimensionConfigRows({
            settings: datasource.settings,
            dimensions: [],
          }),
          after: dimensionSettings.length
            ? applyDimensionConfigChanges(
                datasource.settings,
                dimensionSettings,
              ).settings
            : datasource.settings,
          checkedSql: [],
        })
      : [];
  const addedSeparateQueries = (precompute: boolean) => {
    const before = separateQueries([]).map((r) => r.dimension);
    return separateQueries([{ dimension, precompute }])
      .map((r) => r.dimension)
      .filter((d) => !before.includes(d));
  };
  const pendingAdded = pending === null ? [] : addedSeparateQueries(pending);
  const pendingQueries =
    pending !== null && pendingAdded.length > 0
      ? separateQueries([{ dimension, precompute: pending }])
      : [];

  const save = async (precompute: boolean) => {
    setSaving(true);
    setSaveError(null);
    try {
      await apiCall(`/datasource/${datasource.id}/dimension-config`, {
        method: "PUT",
        body: JSON.stringify({
          dimensionSettings: [{ dimension, precompute }],
        }),
      });
      await mutateDefinitions();
    } catch (e) {
      setSaveError(e.message);
    } finally {
      setSaving(false);
    }
  };

  if (precomputeOffForOrg) {
    return (
      <PrecomputeUnavailableCallout
        hasPrecomputeFeature={hasPrecomputeFeature}
      />
    );
  }

  return (
    <Frame px="5" py="4" mb="0">
      {pending !== null && (
        <ConfirmDialog
          title={
            pending ? `Pre-compute ${column}?` : `Stop pre-computing ${column}?`
          }
          content={
            <Flex direction="column" gap="3">
              {!pending && (
                <Text>
                  Experiment updates will no longer pre-compute {column}, and it
                  won&apos;t be used for post-stratification.
                </Text>
              )}
              {pendingQueries.length > 0 && (
                <SeparateQueriesWarning
                  rows={pendingQueries}
                  savePrecomputesMore={pendingAdded.some(
                    (d) => d !== dimension,
                  )}
                />
              )}
            </Flex>
          }
          yesText={pending ? "Pre-compute" : "Stop pre-computing"}
          onConfirm={async () => {
            const precompute = pending;
            setPending(null);
            await save(precompute);
          }}
          onCancel={() => setPending(null)}
        />
      )}
      <Flex direction="column" gap="2">
        <Tooltip content={disabledReason} enabled={!!disabledReason}>
          <Flex display="inline-flex" tabIndex={disabledReason ? 0 : undefined}>
            <Switch
              value={locked || row.precompute}
              disabled={!!disabledReason || saving}
              onChange={(on) => {
                // Saving can confirm the settings, which may add queries for
                // other dimensions too
                if (!on || addedSeparateQueries(on).length > 0) {
                  setPending(on);
                  return;
                }
                void save(on);
              }}
              label="Pre-compute on every experiment update"
              description={
                hasIncrementalRefresh
                  ? "Applies to experiments analyzed by the identifier types below."
                  : "Applies to experiments analyzed by the identifier types below that have values."
              }
            />
          </Flex>
        </Tooltip>
        {saveError && <Callout status="error">{saveError}</Callout>}
      </Flex>
    </Frame>
  );
}
