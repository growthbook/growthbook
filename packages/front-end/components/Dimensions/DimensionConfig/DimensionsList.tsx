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
import {
  datasourceHasWritableEphemeralPipeline,
  getIsExperimentIncludedInIncrementalRefresh,
} from "@/services/experiments";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import useOrgSettings from "@/hooks/useOrgSettings";
import useUnsavedChangesGuard from "@/hooks/useUnsavedChangesGuard";
import DataSourcePicker from "@/components/DataSourcePicker";
import { DocLink } from "@/components/DocLink";
import EmptyState from "@/components/EmptyState";
import DimensionForm from "@/components/Dimensions/DimensionForm";
import StagedEditsBar from "@/components/StagedEdits/StagedEditsBar";
import SearchFilterRow from "@/components/Search/SearchFilterRow";
import DimensionSearchFilters from "@/components/Search/DimensionSearchFilters";
import { EAQ_ANCHOR_ID } from "@/pages/datasources/[did]";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Checkbox from "@/ui/Checkbox";
import ConfirmDialog from "@/ui/ConfirmDialog";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import LinkButton from "@/ui/LinkButton";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import Tooltip from "@/ui/Tooltip";
import {
  DropdownMenu,
  DropdownMenuItem,
  MoreMenuTrigger,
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
  const router = useRouter();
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

  const identifierTypes = [
    ...new Set(rows.flatMap((r) => r.identifierTypes)),
  ].sort();
  const {
    items,
    searchInputProps,
    isFiltered,
    clear,
    syntaxFilters,
    setSearchValue,
    SortableTableColumnHeader,
  } = useSearch({
    items: rows,
    localStorageKey: "dimension-config",
    defaultSortField: "name",
    defaultSortDir: 1,
    subtleSortIcons: true,
    searchFields: ["name", "identifierTypes"],
    disableUrlSearchTerm: true,
    searchTermFilters: {
      name: (r) => r.name,
      source: (r) => [r.source === "sql" ? "sql" : "assignment", r.sourceLabel],
      identifier: (r) => r.identifierTypes,
    },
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
  const canEditPipeline =
    !!datasource.properties?.supportsWritingTables &&
    hasCommercialFeature("pipeline-mode");
  const addButton = hasFileConfig() ? null : (
    <Tooltip
      content="You don't have permission to add dimensions."
      enabled={!permissionsUtil.canCreateDimension({})}
    >
      <Button
        disabled={!permissionsUtil.canCreateDimension({})}
        onClick={() => setDimensionForm({ datasource: datasource.id })}
      >
        Add dimension
      </Button>
    </Tooltip>
  );
  const sqlCounts = countPrecomputedSqlDimensions(draftSqlDimensions);
  const overBudget = rows.filter((r) => r.overBudgetExposureQueryIds.length);
  // Pre-computed dimensions outside post-stratification run their own queries
  // on each update unless incremental refresh covers new experiments.
  const costlyCount = getIsExperimentIncludedInIncrementalRefresh(
    datasource,
    undefined,
    "standard",
  )
    ? 0
    : rows.filter(
        (r) =>
          r.precompute &&
          (r.source === "sql" ||
            r.exposureQueryIds.some(
              (id) => !r.postStratificationExposureQueryIds.includes(id),
            )),
      ).length;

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
  const nameList = (names: string[]) =>
    names.length < 2
      ? names.join("")
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

  // What each save does to post-stratification, per assignment query.
  const postStratificationEffects = exposureQueries.flatMap((q) => {
    const moved = columnChanges.filter((c) =>
      c.postStratificationExposureQueryIds.includes(q.id),
    );
    if (!moved.length) return [];
    const added = moved
      .filter((c) => c.precompute)
      .map((c) => rowName(c.dimension));
    const removed = moved
      .filter((c) => !c.precompute)
      .map((c) => rowName(c.dimension));
    const after = (
      draftSettings.queries?.exposure?.find((d) => d.id === q.id)
        ?.postStratificationDimensions ?? []
    ).map(rowName);
    return [{ id: q.id, name: q.name, added, removed, after }];
  });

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
            <Flex direction="column" gap="3" mt="5" mb="2">
              <Box asChild pl="4" m="0">
                <ul>
                  {started.map((key) => (
                    <li key={key}>
                      <Text color="text-high">
                        Start pre-computing{" "}
                        <Text weight="semibold">{rowName(key)}</Text>
                      </Text>
                    </li>
                  ))}
                  {stopped.map((key) => (
                    <li key={key}>
                      <Text color="text-high">
                        Stop pre-computing{" "}
                        <Text weight="semibold">{rowName(key)}</Text>
                      </Text>
                    </li>
                  ))}
                </ul>
              </Box>
              {postStratificationEffects.map((e) => (
                <Callout
                  key={e.id}
                  status={e.removed.length ? "warning" : "info"}
                >
                  {[
                    e.added.length
                      ? `${nameList(e.added)} will also be added to post-stratification on ${e.name}.`
                      : "",
                    e.removed.length
                      ? `${nameList(e.removed)} will also be removed from post-stratification on ${e.name}.`
                      : "",
                    e.after.length
                      ? `Post-stratification will use ${nameList(e.after)}.`
                      : "Post-stratification will use no dimensions.",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                </Callout>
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
            <Flex align="center" gap="3">
              {rows.length > 0 && addButton}
              {canEditPipeline && (
                <DropdownMenu
                  trigger={<MoreMenuTrigger label="More options" size="lg" />}
                  menuPlacement="end"
                >
                  <DropdownMenuItem
                    onClick={() => {
                      router.push(`/datasources/${datasource.id}#settings`);
                    }}
                  >
                    Edit Data Pipeline Settings
                  </DropdownMenuItem>
                </DropdownMenu>
              )}
            </Flex>
          </Flex>
          <Text as="div" color="text-low">
            User properties, like country or browser, that experiment results
            can be broken down by. Pre-computed dimensions are ready on every
            results update. <DocLink docSection="dimensions">View docs</DocLink>
          </Text>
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

        {rows.length === 0 ? (
          <EmptyState
            title="Add your first dimension"
            description="Add a column to an assignment query, or write a SQL dimension that looks up a property by identifier."
            leftButton={null}
            rightButton={addButton}
          />
        ) : (
          <>
            {precomputeOffForOrg && (
              <Callout status="info">
                Pre-computed dimensions are turned off for your organization, so
                none of these are pre-computed.{" "}
                <Link href="/settings">Change it in General Settings</Link>
              </Callout>
            )}
            {!precomputeOffForOrg && costlyCount > 0 && (
              <Callout
                status="warning"
                action={
                  canEditPipeline ? (
                    <LinkButton
                      href={`/datasources/${datasource.id}#settings`}
                      color="inherit"
                    >
                      Change pipeline
                    </LinkButton>
                  ) : undefined
                }
              >
                <Text as="div" weight="semibold">
                  {costlyCount === 1
                    ? "1 pre-computed dimension is adding query costs"
                    : `${costlyCount} pre-computed dimensions are adding query costs`}
                </Text>
                {datasource.name} isn&apos;t on incremental refresh, so each one
                runs its own queries on every experiment update.
              </Callout>
            )}
            {!precomputeOffForOrg && overBudget.length > 0 && (
              <Callout status="warning">
                {overBudget.length === 1 ? (
                  <>
                    <Text weight="semibold">{overBudget[0].name}</Text>
                    {" doesn't"}
                  </>
                ) : (
                  `${overBudget.length} pre-computed dimensions don't`
                )}{" "}
                {`fit within the ${MAX_PRECOMPUTED_DIMENSION_CELLS.toLocaleString()}-cell limit in every assignment query, so experiments on those queries skip ${overBudget.length === 1 ? "it" : "them"}. Experiments with more than 2 variations fit fewer dimensions.`}
              </Callout>
            )}

            <SearchFilterRow
              search={
                <TextField
                  placeholder="Search dimensions"
                  aria-label="Search dimensions"
                  {...searchInputProps}
                />
              }
              filters={
                <DimensionSearchFilters
                  searchInputProps={searchInputProps}
                  syntaxFilters={syntaxFilters}
                  setSearchValue={setSearchValue}
                  identifierTypes={identifierTypes}
                />
              }
            />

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
                  <TableColumnHeader justify="center">
                    Post-stratification ({postStratificationCount})
                  </TableColumnHeader>
                  <TableColumnHeader justify="center">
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
                        <Text weight="medium">{row.name}</Text>
                      </TableCell>
                      <TableCell>{row.sourceLabel}</TableCell>
                      <TableCell>
                        <Flex gap="1" wrap="wrap">
                          {row.identifierTypes.map((t) => (
                            <Badge
                              key={t}
                              label={t}
                              color="gray"
                              variant="soft"
                              radius="small"
                            />
                          ))}
                        </Flex>
                      </TableCell>
                      <TableCell justify="center">
                        {removedFromPostStratification ? (
                          <Text color="text-low">Removed on save</Text>
                        ) : row.postStratificationExposureQueryIds.length ? (
                          <PostStratificationStatus
                            used={row.postStratificationExposureQueryIds}
                            all={row.exposureQueryIds}
                            queryList={queryList}
                          />
                        ) : null}
                      </TableCell>
                      <TableCell justify="center">
                        {/* A block wrapper, so the inline label doesn't sit on the text baseline. */}
                        <Flex justify="center">
                          <Checkbox
                            value={precomputeOffForOrg ? false : row.precompute}
                            setValue={(v) => togglePrecompute(row, v)}
                            disabled={!!disabledReason}
                            disabledMessage={disabledReason ?? undefined}
                            label={
                              <VisuallyHidden>
                                Pre-compute {row.name}
                              </VisuallyHidden>
                            }
                          />
                        </Flex>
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
                <Button variant="ghost" onClick={clear}>
                  Clear filters
                </Button>
              </Flex>
            )}
          </>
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

function PostStratificationStatus({
  used,
  all,
  queryList,
}: {
  used: string[];
  all: string[];
  queryList: (ids: string[]) => string;
}) {
  const unused = all.filter((id) => !used.includes(id));
  const description = unused.length
    ? `Used in ${queryList(used)}. Not used in ${queryList(unused)}.`
    : `Used in ${queryList(used)}`;
  return (
    <Tooltip content={description}>
      <Flex
        tabIndex={0}
        aria-label={`Post-stratification: ${description}`}
        display="inline-flex"
      >
        {unused.length ? (
          <Text color="text-low">{`${used.length} of ${all.length}`}</Text>
        ) : (
          <PiCheck />
        )}
      </Flex>
    </Tooltip>
  );
}
