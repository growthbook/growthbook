import { useMemo, useState } from "react";
import { useRouter } from "next/router";
import { Box, Flex, VisuallyHidden } from "@radix-ui/themes";
import { PiCheck, PiInfo } from "react-icons/pi";
import {
  applyDimensionConfigChanges,
  countPrecomputedSqlDimensions,
  DimensionConfigRow,
  getDimensionConfigRows,
  MAX_PRECOMPUTED_DIMENSION_CELLS,
} from "shared/experiments";
import { MAX_PRECOMPUTED_UNIT_DIMENSIONS } from "shared/constants";
import { DimensionInterface } from "shared/types/dimension";
import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import { hasFileConfig } from "@/services/env";
import { useSearch } from "@/services/search";
import { datasourceHasWritableEphemeralPipeline } from "@/services/experiments";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import useOrgSettings from "@/hooks/useOrgSettings";
import useUnsavedChangesGuard from "@/hooks/useUnsavedChangesGuard";
import DataSourcePicker from "@/components/DataSourcePicker";
import DimensionForm from "@/components/Dimensions/DimensionForm";
import StagedEditsBar from "@/components/StagedEdits/StagedEditsBar";
import { EAQ_ANCHOR_ID } from "@/pages/datasources/[did]";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Checkbox from "@/ui/Checkbox";
import ConfirmDialog from "@/ui/ConfirmDialog";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import Tooltip from "@/ui/Tooltip";
import { Select, SelectItem } from "@/ui/Select";
import {
  DropdownMenu,
  DropdownMenuItem,
  ROW_MENU_COLUMN_WIDTH,
  RowMenuTrigger,
} from "@/ui/DropdownMenu";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import LoadingOverlay from "@/components/LoadingOverlay";
import useSelectedDatasource from "./useSelectedDatasource";

const WATCH_QUERY = ["datasource"];

const SOURCE_LABELS: Record<DimensionConfigRow["source"], string> = {
  exposureQuery: "Assignment Query",
  sql: "SQL",
};

type ListRow = DimensionConfigRow & {
  id: string;
  sourceLabel: string;
  sqlDimension: DimensionInterface | null;
};

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export default function DimensionsList() {
  const { datasource, options, setDatasource } = useSelectedDatasource();
  const { dimensions, mutateDefinitions, ready, error } = useDefinitions();
  const { apiCall } = useAuth();
  const { hasCommercialFeature } = useUser();
  const orgSettings = useOrgSettings();
  const permissionsUtil = usePermissionsUtil();

  // Pending pre-compute flags, keyed by dimension key or SQL dimension id
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  const [confirming, setConfirming] = useState(false);
  const [dimensionForm, setDimensionForm] =
    useState<Partial<DimensionInterface> | null>(null);
  const [sourceFilter, setSourceFilter] = useState("all");
  const [identifierTypeFilter, setIdentifierTypeFilter] = useState("all");

  const draftCount = Object.keys(draft).length;
  const guard = useUnsavedChangesGuard(
    draftCount > 0,
    () => setDraft({}),
    WATCH_QUERY,
  );

  const sqlDimensions = useMemo(
    () => dimensions.filter((d) => d.datasource === datasource?.id),
    [dimensions, datasource?.id],
  );

  const { settings: draftSettings, changes: columnChanges } = useMemo(() => {
    if (!datasource) return { settings: null, changes: [] };
    return applyDimensionConfigChanges(
      datasource.settings,
      Object.entries(draft)
        .filter(([key]) => key.startsWith("exp:"))
        .map(([dimension, precompute]) => ({ dimension, precompute })),
    );
  }, [datasource, draft]);

  const draftSqlDimensions = useMemo(
    () =>
      sqlDimensions.map((d) => ({
        ...d,
        precompute: draft[d.id] ?? !!d.precompute,
      })),
    [sqlDimensions, draft],
  );

  const rows: ListRow[] = useMemo(() => {
    if (!draftSettings) return [];
    return getDimensionConfigRows({
      settings: draftSettings,
      dimensions: draftSqlDimensions,
    }).map((row) => ({
      ...row,
      id: row.dimension,
      sourceLabel: SOURCE_LABELS[row.source],
      sqlDimension:
        sqlDimensions.find(
          (d) => row.source === "sql" && d.id === row.dimension,
        ) ?? null,
    }));
  }, [draftSettings, draftSqlDimensions, sqlDimensions]);

  const identifierTypes = [...new Set(rows.flatMap((r) => r.identifierTypes))];
  const {
    items,
    searchInputProps,
    isFiltered,
    clear,
    SortableTableColumnHeader,
  } = useSearch({
    items: rows,
    localStorageKey: "dimension-config",
    defaultSortField: "name",
    defaultSortDir: 1,
    subtleSortIcons: true,
    searchFields: ["name", "identifierTypes"],
    disableUrlSearchTerm: true,
    filterResults: (items) =>
      items.filter(
        (r) =>
          (sourceFilter === "all" || r.source === sourceFilter) &&
          (identifierTypeFilter === "all" ||
            r.identifierTypes.includes(identifierTypeFilter)),
      ),
    searchTermFilterDeps: [sourceFilter, identifierTypeFilter],
  });

  if (!ready && !error) return <LoadingOverlay />;
  if (error) {
    return (
      <Box className="container-fluid pagecontents" p="3">
        <Callout status="error">
          There was an error loading the list of dimensions.
        </Callout>
      </Box>
    );
  }
  if (!datasource || !draftSettings) {
    return (
      <Box className="container-fluid pagecontents" p="3">
        <Heading as="h1" size="xl">
          Dimensions
        </Heading>
        <Callout status="info" mt="3">
          Dimensions are only available on a Data Source that supports them.
        </Callout>
      </Box>
    );
  }

  const exposureQueries = datasource.settings.queries?.exposure ?? [];
  const queryName = (id: string) =>
    exposureQueries.find((q) => q.id === id)?.name ?? id;
  const isManagedWarehouse = datasource.type === "growthbook_clickhouse";

  // A missing setting counts as off, to match the snapshot code
  const precomputeOffForOrg =
    !hasCommercialFeature("precomputed-dimensions") ||
    orgSettings?.disablePrecomputedDimensions !== false;
  const canEditColumns =
    !hasFileConfig() &&
    !precomputeOffForOrg &&
    permissionsUtil.canUpdateDataSourceSettings(datasource);
  const hasPipeline = datasourceHasWritableEphemeralPipeline(
    datasource,
    hasCommercialFeature("pipeline-mode"),
  );
  const sqlCounts = countPrecomputedSqlDimensions(draftSqlDimensions);
  const overBudget = rows.filter((r) =>
    r.problems.some((p) => p.type === "over-budget"),
  );

  const precomputeDisabledReason = (row: ListRow): string | null => {
    if (hasFileConfig()) return "Dimensions are managed by config.yml.";
    if (row.source === "exposureQuery") {
      if (precomputeOffForOrg) {
        return "Pre-computed dimensions are turned off for your organization.";
      }
      return canEditColumns
        ? null
        : "You don't have permission to edit this Data Source's settings.";
    }
    const dimension = row.sqlDimension;
    if (!dimension) return null;
    if (dimension.managedBy) {
      return `This dimension is managed by ${dimension.managedBy === "config" ? "config.yml" : "the API"}.`;
    }
    if (!permissionsUtil.canUpdateDimension(dimension, dimension)) {
      return "You don't have permission to edit this dimension.";
    }
    if (row.precompute) return null;
    if (!hasPipeline) {
      return "Pre-computing a SQL dimension requires ephemeral Pipeline Mode on this Data Source.";
    }
    if (
      (sqlCounts.get(dimension.userIdType) ?? 0) >=
      MAX_PRECOMPUTED_UNIT_DIMENSIONS
    ) {
      return `Only ${MAX_PRECOMPUTED_UNIT_DIMENSIONS} SQL dimensions on ${dimension.userIdType} can be pre-computed.`;
    }
    return null;
  };

  const savedPrecompute = (row: ListRow) =>
    row.sqlDimension
      ? !!row.sqlDimension.precompute
      : !!datasource.settings.dimensionSettings?.find(
          (s) => s.dimension === row.dimension,
        )?.precompute;

  const togglePrecompute = (row: ListRow, value: boolean) => {
    setDraft((current) => {
      const next = { ...current };
      if (value === savedPrecompute(row)) delete next[row.dimension];
      else next[row.dimension] = value;
      return next;
    });
  };

  const sqlChanges = sqlDimensions.filter(
    (d) => d.id in draft && draft[d.id] !== !!d.precompute,
  );
  const started = [
    ...columnChanges.filter((c) => c.precompute).map((c) => c.dimension),
    ...sqlChanges.filter((d) => draft[d.id]).map((d) => d.id),
  ];
  const stopped = [
    ...columnChanges.filter((c) => !c.precompute).map((c) => c.dimension),
    ...sqlChanges.filter((d) => !draft[d.id]).map((d) => d.id),
  ];
  const rowName = (key: string) =>
    rows.find((r) => r.dimension === key)?.name ?? key;
  const queryList = (ids: string[]) => ids.map(queryName).join(", ");

  const save = async () => {
    await apiCall(`/datasource/${datasource.id}/dimension-config`, {
      method: "PUT",
      body: JSON.stringify({
        dimensionSettings: Object.entries(draft).map(
          ([dimension, precompute]) => ({ dimension, precompute }),
        ),
      }),
    });
    await mutateDefinitions();
    setDraft({});
    setConfirming(false);
  };

  const postStratificationCount = rows.filter(
    (r) => r.postStratificationExposureQueryIds.length,
  ).length;
  const precomputeCount = rows.filter((r) => r.precompute).length;

  return (
    <Box className="container-fluid pagecontents" p="3">
      {dimensionForm && (
        <DimensionForm
          close={() => setDimensionForm(null)}
          current={dimensionForm}
        />
      )}
      {confirming && (
        <ConfirmDialog
          title={`Save changes to ${datasource.name}?`}
          content={
            <Flex direction="column" gap="2" mt="2">
              {started.length > 0 && (
                <Text>
                  Start pre-computing: {started.map(rowName).join(", ")}
                </Text>
              )}
              {stopped.length > 0 && (
                <Text>
                  Stop pre-computing: {stopped.map(rowName).join(", ")}
                </Text>
              )}
              {columnChanges
                .filter((c) => c.postStratificationExposureQueryIds.length)
                .map((c) => (
                  <Text key={c.dimension}>
                    {rowName(c.dimension)} will also be{" "}
                    {c.precompute ? "added to" : "removed from"}{" "}
                    post-stratification in{" "}
                    {queryList(c.postStratificationExposureQueryIds)}.
                  </Text>
                ))}
            </Flex>
          }
          yesText="Save changes"
          onConfirm={save}
          onCancel={() => setConfirming(false)}
        />
      )}
      {(guard.pendingHref || guard.confirmingSwitch) && (
        <ConfirmDialog
          title="Leave without saving?"
          content="You have unsaved changes to these dimensions. Leaving discards them."
          yesText="Keep editing"
          noText="Leave"
          onConfirm={guard.cancelNavigation}
          onCancel={guard.confirmNavigation}
          onDismiss={guard.cancelNavigation}
        />
      )}

      <Flex direction="column" gap="4">
        <Flex direction="column" gap="2">
          <Flex align="center" justify="between" gap="3" wrap="wrap">
            <Heading as="h1" size="xl">
              Dimensions
            </Heading>
            {!hasFileConfig() && (
              <Tooltip
                content="You don't have permission to add dimensions."
                enabled={!permissionsUtil.canCreateDimension({})}
              >
                <Button
                  disabled={!permissionsUtil.canCreateDimension({})}
                  onClick={() =>
                    setDimensionForm({ datasource: datasource.id })
                  }
                >
                  Add dimension
                </Button>
              </Tooltip>
            )}
          </Flex>
          {options.length > 1 && (
            // Lines the ghost button's icon up with the title.
            <Box ml="-3">
              <DataSourcePicker
                value={datasource.id}
                options={options}
                onChange={(id) => guard.confirmThen(() => setDatasource(id))}
                confirmMessage={null}
              />
            </Box>
          )}
        </Flex>

        {precomputeOffForOrg && (
          <Callout status="info">
            Pre-computed dimensions are turned off for your organization, so
            none of these are pre-computed.{" "}
            <Link href="/settings">Change it in General Settings</Link>
          </Callout>
        )}
        {!precomputeOffForOrg && overBudget.length > 0 && (
          <Callout status="warning">
            {overBudget.length === 1
              ? `${overBudget[0].name} doesn't`
              : `${overBudget.length} pre-computed dimensions don't`}{" "}
            {`fit within the ${MAX_PRECOMPUTED_DIMENSION_CELLS.toLocaleString()}-cell limit in every assignment query, so experiments on those queries skip ${overBudget.length === 1 ? "it" : "them"}. Experiments with more than 2 variations fit fewer dimensions.`}
          </Callout>
        )}

        <Flex gap="3" align="end" wrap="wrap">
          <Box flexGrow="1" style={{ maxWidth: 320 }}>
            <TextField
              placeholder="Search dimensions"
              aria-label="Search dimensions"
              {...searchInputProps}
            />
          </Box>
          <Select
            label="Source"
            value={sourceFilter}
            setValue={setSourceFilter}
          >
            <SelectItem value="all">All sources</SelectItem>
            <SelectItem value="exposureQuery">Assignment Query</SelectItem>
            <SelectItem value="sql">SQL</SelectItem>
          </Select>
          <Select
            label="Identifier type"
            value={identifierTypeFilter}
            setValue={setIdentifierTypeFilter}
          >
            <SelectItem value="all">All identifier types</SelectItem>
            {identifierTypes.map((t) => (
              <SelectItem key={t} value={t}>
                {t}
              </SelectItem>
            ))}
          </Select>
        </Flex>

        <Table variant="list" stickyHeader roundedCorners>
          <TableHeader>
            <TableRow>
              <SortableTableColumnHeader field="name">
                Dimension
              </SortableTableColumnHeader>
              <SortableTableColumnHeader
                field="sourceLabel"
                endAdornment={
                  <Tooltip content="Assignment Query dimensions are columns in your experiment assignment query, captured at exposure. Only these can be used for post-stratification. SQL dimensions are separate queries joined by unit.">
                    <Flex
                      tabIndex={0}
                      aria-label="More information about Source"
                      display="inline-flex"
                      ml="1"
                      style={{ verticalAlign: "middle" }}
                    >
                      <PiInfo color="var(--color-text-low)" />
                    </Flex>
                  </Tooltip>
                }
              >
                Source
              </SortableTableColumnHeader>
              <TableColumnHeader>Identifier types</TableColumnHeader>
              <TableColumnHeader>
                Post-stratification ({postStratificationCount})
              </TableColumnHeader>
              <TableColumnHeader>
                Pre-compute ({precomputeCount})
              </TableColumnHeader>
              <TableColumnHeader style={{ width: ROW_MENU_COLUMN_WIDTH }} />
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((row) => {
              const disabledReason = precomputeDisabledReason(row);
              const removedFromPostStratification =
                !row.precompute &&
                columnChanges.some(
                  (c) =>
                    c.dimension === row.dimension &&
                    c.postStratificationExposureQueryIds.length,
                );
              return (
                <TableRow key={row.id}>
                  <TableCell>
                    <Flex direction="column" gap="1">
                      <Text weight="medium">{row.name}</Text>
                      {!precomputeOffForOrg &&
                        (["no-values", "over-budget"] as const).map((type) => {
                          const ids = row.problems
                            .filter((p) => p.type === type)
                            .map((p) => p.exposureQueryId);
                          if (!ids.length) return null;
                          const label =
                            type === "no-values" ? "No values" : "Over budget";
                          return ids.length === 1 ? (
                            <HelperText key={type} status="warning" size="sm">
                              {`${label} in the ${queryName(ids[0])} query`}
                            </HelperText>
                          ) : (
                            <Tooltip key={type} content={queryList(ids)}>
                              <Flex
                                tabIndex={0}
                                aria-label={`${label} in ${queryList(ids)}`}
                                display="inline-flex"
                              >
                                <HelperText status="warning" size="sm">
                                  {`${label} in ${ids.length} assignment queries`}
                                </HelperText>
                              </Flex>
                            </Tooltip>
                          );
                        })}
                    </Flex>
                  </TableCell>
                  <TableCell>{row.sourceLabel}</TableCell>
                  <TableCell>
                    <Text mono>{row.identifierTypes.join(", ")}</Text>
                  </TableCell>
                  <TableCell>
                    {removedFromPostStratification ? (
                      <Text color="text-low">Removed on save</Text>
                    ) : row.postStratificationExposureQueryIds.length ? (
                      <Tooltip
                        content={`Used in ${queryList(row.postStratificationExposureQueryIds)}`}
                      >
                        <Flex
                          tabIndex={0}
                          aria-label={`Used for post-stratification in ${queryList(row.postStratificationExposureQueryIds)}`}
                          display="inline-flex"
                        >
                          <PiCheck />
                        </Flex>
                      </Tooltip>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <Checkbox
                      value={precomputeOffForOrg ? false : row.precompute}
                      setValue={(v) => togglePrecompute(row, v)}
                      disabled={!!disabledReason}
                      disabledMessage={disabledReason ?? undefined}
                      label={
                        <VisuallyHidden>Pre-compute {row.name}</VisuallyHidden>
                      }
                    />
                  </TableCell>
                  <TableCell>
                    <RowActions
                      row={row}
                      datasource={datasource}
                      isManagedWarehouse={isManagedWarehouse}
                      onEdit={setDimensionForm}
                      onDelete={async (dimension) => {
                        await apiCall(`/dimensions/${dimension.id}`, {
                          method: "DELETE",
                        });
                        await mutateDefinitions();
                      }}
                    />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {isFiltered && items.length === 0 && (
          <Flex align="center" gap="2">
            <Text>No dimensions match your search and filters.</Text>
            <Button
              variant="ghost"
              onClick={() => {
                clear();
                setSourceFilter("all");
                setIdentifierTypeFilter("all");
              }}
            >
              Clear filters
            </Button>
          </Flex>
        )}
        {rows.length === 0 && (
          <Callout status="info">
            This Data Source has no dimensions yet. Add a column to an
            assignment query, or add a SQL dimension.
          </Callout>
        )}
      </Flex>

      {draftCount > 0 && (
        <StagedEditsBar
          pinned="page"
          changes={
            <Text weight="medium">{plural(draftCount, "unsaved change")}</Text>
          }
          saving={false}
          onDiscard={() => setDraft({})}
          onSave={() => setConfirming(true)}
        />
      )}
    </Box>
  );
}

function RowActions({
  row,
  datasource,
  isManagedWarehouse,
  onEdit,
  onDelete,
}: {
  row: ListRow;
  datasource: DataSourceInterfaceWithParams;
  isManagedWarehouse: boolean;
  onEdit: (dimension: DimensionInterface) => void;
  onDelete: (dimension: DimensionInterface) => Promise<void>;
}) {
  const router = useRouter();
  const permissionsUtil = usePermissionsUtil();
  const dimension = row.sqlDimension;
  const items = dimension
    ? !dimension.managedBy && !hasFileConfig()
      ? [
          permissionsUtil.canUpdateDimension(dimension, {}) && (
            <DropdownMenuItem key="edit" onClick={() => onEdit(dimension)}>
              Edit
            </DropdownMenuItem>
          ),
          permissionsUtil.canDeleteDimension(dimension) && (
            <DropdownMenuItem
              key="delete"
              color="red"
              confirmation={{
                confirmationTitle: `Delete ${dimension.name}?`,
                cta: "Delete",
                ctaColor: "red",
                submit: () => onDelete(dimension),
                getConfirmationContent: async () =>
                  "Experiments that use this dimension will no longer be able to break down results by it.",
              }}
            >
              Delete
            </DropdownMenuItem>
          ),
        ].filter(Boolean)
      : []
    : isManagedWarehouse
      ? []
      : [
          <DropdownMenuItem
            key="manage"
            onClick={() => {
              router.push(`/datasources/${datasource.id}#${EAQ_ANCHOR_ID}`);
            }}
          >
            Manage via Data Source
          </DropdownMenuItem>,
        ];
  if (!items.length) return null;
  return (
    <DropdownMenu
      trigger={<RowMenuTrigger label={`Actions for ${row.name}`} />}
      menuPlacement="end"
    >
      {items}
    </DropdownMenu>
  );
}
