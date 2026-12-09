import { Fragment, useMemo, useState } from "react";
import { useRouter } from "next/router";
import { Box, Flex } from "@radix-ui/themes";
import { PiCheck } from "react-icons/pi";
import {
  MAX_PRECOMPUTED_DIMENSION_CELLS,
  getColumnsWithValues,
} from "shared/experiments";
import { DimensionInterface } from "shared/types/dimension";
import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import { envAllowsCreatingDimensions, hasFileConfig } from "@/services/env";
import { useSearch } from "@/services/search";
import { datasourceHasWritablePipeline } from "@/services/experiments";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import useOrgSettings from "@/hooks/useOrgSettings";
import DataSourcePicker from "@/components/DataSourcePicker";
import { DocLink } from "@/components/DocLink";
import EmptyState from "@/components/EmptyState";
import DimensionForm from "@/components/Dimensions/DimensionForm";
import SearchFilterRow from "@/components/Search/SearchFilterRow";
import DimensionSearchFilters from "@/components/Search/DimensionSearchFilters";
import { EAQ_ANCHOR_ID } from "@/pages/datasources/[did]";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import LinkButton from "@/ui/LinkButton";
import PremiumCallout from "@/ui/PremiumCallout";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";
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
import {
  DimensionConfigRow,
  getDimensionConfigRows,
} from "./dimensionConfigRows";
import useSelectedDatasource from "./useSelectedDatasource";
import EditPrecomputeModal, { PrecomputeRow } from "./EditPrecomputeModal";
import IdentifierTypeBadges from "./IdentifierTypeBadges";

// Whether pre-compute can be turned on or off for assignment query columns
export function usePrecomputeAccess(
  datasource: DataSourceInterfaceWithParams | null,
) {
  const { hasCommercialFeature } = useUser();
  const orgSettings = useOrgSettings();
  const permissionsUtil = usePermissionsUtil();
  const hasPrecomputeFeature = hasCommercialFeature("precomputed-dimensions");
  // A missing setting counts as off, to match the snapshot code
  const precomputeOffForOrg =
    !hasPrecomputeFeature ||
    orgSettings?.disablePrecomputedDimensions !== false;
  return {
    hasPrecomputeFeature,
    precomputeOffForOrg,
    canEditExposureDimensions:
      !!datasource &&
      !hasFileConfig() &&
      !precomputeOffForOrg &&
      permissionsUtil.canUpdateDataSourceSettings(datasource),
  };
}

function getDimensionDetailPath(
  datasourceId: string,
  dimension: string,
): string {
  return `/dimensions/${encodeURIComponent(datasourceId)}/${encodeURIComponent(dimension)}`;
}

const SOURCE_LABELS: Record<DimensionConfigRow["source"], string> = {
  exposureQuery: "Assignment Query",
  sql: "SQL",
};

type ListRow = PrecomputeRow & { id: string };

export default function DimensionsList() {
  const router = useRouter();
  const { datasource, options, setDatasource } = useSelectedDatasource();
  const { datasources, dimensions, mutateDefinitions, ready, error } =
    useDefinitions();
  const { apiCall } = useAuth();
  const { hasCommercialFeature } = useUser();
  const permissionsUtil = usePermissionsUtil();
  const precomputeAccess = usePrecomputeAccess(datasource);

  const [dimensionForm, setDimensionForm] =
    useState<Partial<DimensionInterface> | null>(null);
  const [editingPrecompute, setEditingPrecompute] = useState(false);

  const sqlDimensions = useMemo(
    () => dimensions.filter((d) => d.datasource === datasource?.id),
    [dimensions, datasource?.id],
  );

  const rows: ListRow[] = useMemo(() => {
    if (!datasource) return [];
    return getDimensionConfigRows({
      settings: datasource.settings,
      dimensions: sqlDimensions,
    }).map((row) => ({
      ...row,
      id: row.dimension,
      sourceLabel: SOURCE_LABELS[row.source],
      sqlDimension:
        sqlDimensions.find(
          (d) => row.source === "sql" && d.id === row.dimension,
        ) ?? null,
    }));
  }, [datasource, sqlDimensions]);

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
  if (!datasource) {
    return (
      <Box className="container-fluid pagecontents" p="3">
        <Heading as="h1" size="xl">
          Dimensions
        </Heading>
        <Box mt="3">
          {datasources.length ? (
            <Callout status="info">
              None of your Data Sources support dimensions.{" "}
              <DocLink docSection="dimensions">View docs</DocLink>
            </Callout>
          ) : (
            <EmptyState
              title="Add your first dimension"
              description="Dimensions break down experiment results by properties like country or browser. Connect a Data Source to add them."
              leftButton={null}
              rightButton={
                <LinkButton href="/datasources">Connect Data Source</LinkButton>
              }
            />
          )}
        </Box>
      </Box>
    );
  }

  const exposureQueries = datasource.settings.queries?.exposure ?? [];
  const isManagedWarehouse = datasource.type === "growthbook_clickhouse";

  const {
    hasPrecomputeFeature,
    precomputeOffForOrg,
    canEditExposureDimensions,
  } = precomputeAccess;
  const canEditPrecompute =
    !hasFileConfig() && !precomputeOffForOrg && rows.length > 0;
  const hasPipeline = datasourceHasWritablePipeline(
    datasource,
    hasCommercialFeature("pipeline-mode"),
  );
  const canEditPipeline =
    !!datasource.properties?.supportsWritingTables &&
    hasCommercialFeature("pipeline-mode");
  const orgCanCreateDimensions =
    !hasFileConfig() || envAllowsCreatingDimensions();
  const canCreateDimension = permissionsUtil.canCreateDimension({});
  const addButton = !orgCanCreateDimensions ? null : (
    <Tooltip
      content="You don't have permission to add dimensions."
      enabled={!canCreateDimension}
    >
      <Flex display="inline-flex" tabIndex={canCreateDimension ? undefined : 0}>
        <Button
          disabled={!canCreateDimension}
          onClick={() => setDimensionForm({ datasource: datasource.id })}
        >
          Add SQL dimension
        </Button>
      </Flex>
    </Tooltip>
  );
  // Without it, only the assignment queries with values pre-compute a column
  const hasIncrementalRefresh =
    hasPipeline && datasource.settings.pipelineSettings?.mode === "incremental";
  const precomputedQueryIds = (row: ListRow) =>
    row.source === "exposureQuery" && !hasIncrementalRefresh
      ? exposureQueries
          .filter(
            (q) =>
              row.exposureQueryIds.includes(q.id) &&
              getColumnsWithValues(q).has(row.name),
          )
          .map((q) => q.id)
      : row.exposureQueryIds;
  const overBudget = rows.filter((r) => r.overBudgetExposureQueryIds.length);

  const queryList = (ids: string[]) =>
    ids
      .map((id) => exposureQueries.find((q) => q.id === id)?.name ?? id)
      .join(", ");

  return (
    <Box className="container-fluid pagecontents" p="3">
      {dimensionForm && (
        <DimensionForm
          close={() => setDimensionForm(null)}
          current={dimensionForm}
          noun="SQL Dimension"
        />
      )}
      {editingPrecompute && (
        <EditPrecomputeModal
          datasource={datasource}
          rows={rows}
          canEditExposureDimensions={canEditExposureDimensions}
          hasPipeline={hasPipeline}
          hasIncrementalRefresh={hasIncrementalRefresh}
          close={() => setEditingPrecompute(false)}
        />
      )}

      <Flex direction="column" gap="4">
        <Flex
          direction={{ initial: "column", sm: "row" }}
          align="start"
          justify="between"
          gap="4"
        >
          <Flex direction="column" gap="2" flexGrow="1" minWidth="0">
            <Heading as="h1" size="xl">
              Dimensions
            </Heading>
            <Text as="div" color="text-low">
              Experiment unit properties, like country or browser, that
              experiment results can be broken down by. Pre-computed dimensions
              are ready on every results update.{" "}
              {!isManagedWarehouse && (
                <>
                  Add Assignment Query dimensions as columns in{" "}
                  {permissionsUtil.canUpdateDataSourceSettings(datasource) ? (
                    <Link
                      href={`/datasources/${datasource.id}#${EAQ_ANCHOR_ID}`}
                    >
                      your assignment queries
                    </Link>
                  ) : (
                    "your assignment queries"
                  )}
                  .{" "}
                </>
              )}
              <DocLink docSection="dimensions">View docs</DocLink>
            </Text>
            {options.length > 1 && (
              // Lines the ghost button's icon up with the title.
              <Box ml="-3">
                <DataSourcePicker
                  value={datasource.id}
                  options={options}
                  onChange={setDatasource}
                  confirmMessage={null}
                />
              </Box>
            )}
          </Flex>
          <Flex align="center" gap="3" flexShrink="0">
            {rows.length > 0 && addButton}
            {(canEditPrecompute || canEditPipeline) && (
              <DropdownMenu
                trigger={<MoreMenuTrigger label="More options" size="lg" />}
                menuPlacement="end"
              >
                {canEditPrecompute && (
                  <DropdownMenuItem onClick={() => setEditingPrecompute(true)}>
                    Edit Pre-Compute
                  </DropdownMenuItem>
                )}
                {canEditPipeline && (
                  <DropdownMenuItem
                    onClick={() => {
                      router.push(`/datasources/${datasource.id}#settings`);
                    }}
                  >
                    Edit Data Pipeline Settings
                  </DropdownMenuItem>
                )}
              </DropdownMenu>
            )}
          </Flex>
        </Flex>

        {rows.length === 0 && !orgCanCreateDimensions ? (
          <Callout status="info">
            Dimensions are managed by <code>config.yml</code>. Dimensions
            defined there show up on this page.{" "}
            <DocLink docSection="config_yml">View docs</DocLink>
          </Callout>
        ) : rows.length === 0 ? (
          <EmptyState
            title="Add your first dimension"
            description="Add a column to an assignment query, or write a SQL dimension that looks up a property by identifier."
            leftButton={
              isManagedWarehouse ? null : permissionsUtil.canUpdateDataSourceSettings(
                  datasource,
                ) ? (
                <LinkButton
                  variant="outline"
                  href={`/datasources/${datasource.id}#${EAQ_ANCHOR_ID}`}
                >
                  Edit assignment queries
                </LinkButton>
              ) : (
                <Tooltip content="You don't have permission to edit this Data Source's assignment queries.">
                  <Flex display="inline-flex" tabIndex={0}>
                    <Button variant="outline" disabled>
                      Edit assignment queries
                    </Button>
                  </Flex>
                </Tooltip>
              )
            }
            rightButton={addButton}
          />
        ) : (
          <>
            {!hasPrecomputeFeature && (
              <PremiumCallout
                commercialFeature="precomputed-dimensions"
                id="dimensions-list-precompute"
                docSection="dimensions"
              >
                Pre-compute dimensions so their results are ready on every
                experiment update.
              </PremiumCallout>
            )}
            {hasPrecomputeFeature && precomputeOffForOrg && (
              <Callout status="info">
                Pre-computed dimensions are turned off for your organization, so
                none of these are pre-computed.{" "}
                <Link href="/settings">Change it in General Settings</Link>
              </Callout>
            )}
            {!precomputeOffForOrg && overBudget.length > 0 && (
              <Callout status="warning">
                {overBudget.map((r, i) => (
                  <Fragment key={r.id}>
                    {i > 0 && (i === overBudget.length - 1 ? " and " : ", ")}
                    <Text weight="semibold">{r.name}</Text>
                  </Fragment>
                ))}
                {overBudget.length === 1 ? " doesn't " : " don't "}
                {`fit within the ${MAX_PRECOMPUTED_DIMENSION_CELLS.toLocaleString()}-cell post-stratification limit in every assignment query, so experiments on those queries skip ${overBudget.length === 1 ? "it" : "them"}. Experiments with more than 2 variations fit fewer dimensions.`}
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
                    help="Assignment Query dimensions are columns in your experiment assignment query, captured at exposure. Only these can be used for post-stratification. SQL dimensions are separate queries joined by identifier type."
                  >
                    Source
                  </SortableTableColumnHeader>
                  <TableColumnHeader>Identifier types</TableColumnHeader>
                  <TableColumnHeader justify="center">
                    Post-stratification
                  </TableColumnHeader>
                  <TableColumnHeader justify="center">
                    Pre-compute
                  </TableColumnHeader>
                  <TableColumnHeader style={{ width: ROW_MENU_COLUMN_WIDTH }} />
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell>
                      {row.source === "exposureQuery" ? (
                        <Link
                          href={getDimensionDetailPath(
                            datasource.id,
                            row.dimension,
                          )}
                        >
                          <TruncatedText text={row.name} maxWidth={320} />
                        </Link>
                      ) : (
                        <TruncatedText text={row.name} maxWidth={320} />
                      )}
                    </TableCell>
                    <TableCell>{row.sourceLabel}</TableCell>
                    <TableCell>
                      <IdentifierTypeBadges types={row.identifierTypes} />
                    </TableCell>
                    <TableCell justify="center">
                      {row.postStratificationExposureQueryIds.length ? (
                        <QueryCoverage
                          label="Post-stratification"
                          used={row.postStratificationExposureQueryIds}
                          all={row.exposureQueryIds}
                          description={(used, unused) =>
                            unused.length
                              ? `Used in ${queryList(used)}. Not used in ${queryList(unused)}.`
                              : `Used in ${queryList(used)}.`
                          }
                        />
                      ) : null}
                    </TableCell>
                    <TableCell justify="center">
                      {row.precompute &&
                        !precomputeOffForOrg &&
                        (row.source === "exposureQuery" ? (
                          <QueryCoverage
                            label="Pre-compute"
                            used={precomputedQueryIds(row)}
                            all={row.exposureQueryIds}
                            description={(used, unused) =>
                              [
                                used.length
                                  ? `Pre-computed in ${queryList(used)}.`
                                  : "",
                                unused.length
                                  ? `Not pre-computed in ${queryList(unused)}, which ${unused.length === 1 ? "has" : "have"} no values, since ${datasource.name} isn't on incremental refresh.`
                                  : "",
                              ]
                                .filter(Boolean)
                                .join(" ")
                            }
                          />
                        ) : (
                          <Flex
                            role="img"
                            aria-label="Pre-computed"
                            display="inline-flex"
                          >
                            <PiCheck />
                          </Flex>
                        ))}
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
                ))}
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
  const canEdit =
    !!dimension &&
    !dimension.managedBy &&
    permissionsUtil.canUpdateDimension(dimension, {});
  const canDelete =
    !!dimension &&
    !dimension.managedBy &&
    permissionsUtil.canDeleteDimension(dimension);
  const canManage = !dimension && !isManagedWarehouse;
  const hasValues = row.source === "exposureQuery";
  if (!canEdit && !canDelete && !canManage && !hasValues) return null;
  return (
    <DropdownMenu
      trigger={<RowMenuTrigger label={`Actions for ${row.name}`} />}
      menuPlacement="end"
    >
      {dimension && canEdit && (
        <DropdownMenuItem onClick={() => onEdit(dimension)}>
          Edit
        </DropdownMenuItem>
      )}
      {dimension && canDelete && (
        <DropdownMenuItem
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
      )}
      {hasValues && (
        <DropdownMenuItem
          onClick={() => {
            router.push(getDimensionDetailPath(datasource.id, row.dimension));
          }}
        >
          Edit
        </DropdownMenuItem>
      )}
      {canManage && (
        <DropdownMenuItem
          onClick={() => {
            router.push(`/datasources/${datasource.id}#${EAQ_ANCHOR_ID}`);
          }}
        >
          Manage via Data Source
        </DropdownMenuItem>
      )}
    </DropdownMenu>
  );
}

// A check when every assignment query uses the dimension, else "1 of 2 queries"
function QueryCoverage({
  label,
  used,
  all,
  description,
}: {
  label: string;
  used: string[];
  all: string[];
  description: (used: string[], unused: string[]) => string;
}) {
  const unused = all.filter((id) => !used.includes(id));
  const text = description(used, unused);
  return (
    <Tooltip content={text}>
      <Flex
        tabIndex={0}
        role="img"
        aria-label={`${label}: ${text}`}
        display="inline-flex"
      >
        {unused.length ? (
          <Text color="text-low">{`${used.length} of ${all.length} ${all.length === 1 ? "query" : "queries"}`}</Text>
        ) : (
          <PiCheck />
        )}
      </Flex>
    </Tooltip>
  );
}
