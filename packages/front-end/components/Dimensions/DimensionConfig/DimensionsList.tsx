import { Fragment, useMemo, useState } from "react";
import { useRouter } from "next/router";
import { Box, Flex } from "@radix-ui/themes";
import { PiCheck, PiInfo, PiWarningFill } from "react-icons/pi";
import {
  MAX_PRECOMPUTED_DIMENSION_CELLS,
  precomputedDimensionsEnabled,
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
  getPrecomputeCoverage,
  PrecomputeCoverage,
} from "./dimensionConfigRows";
import useSelectedDatasource from "./useSelectedDatasource";
import EditPrecomputeModal, { PrecomputeRow } from "./EditPrecomputeModal";
import IdentifierTypeBadges from "./IdentifierTypeBadges";

// Whether pre-compute can be turned on or off for Exposure Dimensions
export function usePrecomputeAccess(
  datasource: DataSourceInterfaceWithParams | null,
) {
  const { hasCommercialFeature } = useUser();
  const orgSettings = useOrgSettings();
  const permissionsUtil = usePermissionsUtil();
  const hasPrecomputeFeature = hasCommercialFeature("precomputed-dimensions");
  const precomputeOffForOrg =
    !hasPrecomputeFeature || !precomputedDimensionsEnabled(orgSettings);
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

export function PrecomputeUnavailableCallout({
  hasPrecomputeFeature,
}: {
  hasPrecomputeFeature: boolean;
}) {
  return hasPrecomputeFeature ? (
    <Callout status="info">
      Pre-computed dimensions are turned off for your organization.{" "}
      <Link href="/settings">Change it in General Settings</Link>
    </Callout>
  ) : (
    <PremiumCallout
      commercialFeature="precomputed-dimensions"
      id="dimension-detail-precompute"
      docSection="dimensions"
    >
      Pre-compute dimensions so their results are ready on every experiment
      update.
    </PremiumCallout>
  );
}

export function getPostStratificationPath(datasourceId: string): string {
  return `/dimensions/${encodeURIComponent(datasourceId)}/post-stratification`;
}

export function getDimensionDetailPath(
  datasourceId: string,
  dimension: string,
): string {
  return `/dimensions/${encodeURIComponent(datasourceId)}/${encodeURIComponent(dimension)}`;
}

const TYPE_LABELS: Record<DimensionConfigRow["type"], string> = {
  exposure: "Exposure",
  sql: "SQL",
};

const MAX_LISTED_QUERIES = 3;
const MAX_CALLOUT_NAMES = 2;
export const SQL_PRECOMPUTE_PAUSED =
  "No longer pre-computed because Pipeline Mode is off. Turn it back on to pre-compute this dimension.";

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
      typeLabel: TYPE_LABELS[row.type],
      sqlDimension:
        sqlDimensions.find(
          (d) => row.type === "sql" && d.id === row.dimension,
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
      type: (r) => r.type,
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
  const supportsPipeline =
    !!datasource.properties?.supportsWritingTables &&
    hasCommercialFeature("pipeline-mode");
  const canEditPipeline =
    supportsPipeline && permissionsUtil.canUpdateDataSourceSettings(datasource);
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
          Add SQL Dimension
        </Button>
      </Flex>
    </Tooltip>
  );
  const hasIncrementalRefresh =
    hasPipeline && datasource.settings.pipelineSettings?.mode === "incremental";
  // Until settings are confirmed, incremental refresh pre-computes a column
  // only where it's post-stratified. Saving them confirms them.
  const gainsOnConfirm =
    hasIncrementalRefresh &&
    canEditExposureDimensions &&
    !datasource.settings.exposureDimensionSettingsConfirmed
      ? rows.filter(
          (r) =>
            r.type === "exposure" &&
            r.precompute &&
            getPrecomputeCoverage({
              row: r,
              settings: datasource.settings,
              hasIncrementalRefresh,
            }).precomputed.length < r.exposureQueryIds.length,
        )
      : [];
  const overBudget = rows.filter((r) => r.overBudgetExposureQueryIds.length);

  const queryList = (ids: string[]) => {
    const names = ids.map(
      (id) => exposureQueries.find((q) => q.id === id)?.name ?? id,
    );
    return names.length > MAX_LISTED_QUERIES
      ? `${names.slice(0, MAX_LISTED_QUERIES - 1).join(", ")} and ${names.length - MAX_LISTED_QUERIES + 1} others`
      : names.join(", ");
  };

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
          gainsOnConfirm={gainsOnConfirm.map((r) => r.dimension)}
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
              {!isManagedWarehouse &&
                "Add Exposure Dimensions as columns in your assignment queries. "}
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
                {canEditPrecompute && exposureQueries.length > 0 && (
                  <DropdownMenuItem
                    onClick={() => {
                      router.push(getPostStratificationPath(datasource.id));
                    }}
                  >
                    Edit Post-Stratification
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
            description="Add a column to an assignment query, or write a SQL Dimension that looks up a property by identifier."
            leftButton={
              isManagedWarehouse ? null : permissionsUtil.canUpdateDataSourceSettings(
                  datasource,
                ) ? (
                <LinkButton
                  href={`/datasources/${datasource.id}#${EAQ_ANCHOR_ID}`}
                >
                  Edit assignment queries
                </LinkButton>
              ) : (
                <Tooltip content="You don't have permission to edit this Data Source's assignment queries.">
                  <Flex display="inline-flex" tabIndex={0}>
                    <Button disabled>Edit assignment queries</Button>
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
                experiments don&apos;t pre-compute or post-stratify by these
                dimensions.{" "}
                <Link href="/settings">Change it in General Settings</Link>
              </Callout>
            )}
            {gainsOnConfirm.length > 0 && (
              <Callout
                status="info"
                action={
                  <Button
                    color="inherit"
                    onClick={() => setEditingPrecompute(true)}
                  >
                    Edit Pre-Compute
                  </Button>
                }
              >
                <NameList names={gainsOnConfirm.map((r) => r.name)} />
                {gainsOnConfirm.length === 1 ? " is" : " are"} only pre-computed
                in some assignment queries. Save your pre-compute settings to
                pre-compute {gainsOnConfirm.length === 1 ? "it" : "them"} in
                every assignment query.
              </Callout>
            )}
            {!precomputeOffForOrg && overBudget.length > 0 && (
              <Callout status="warning">
                <NameList
                  names={overBudget.map((r) => r.name)}
                  max={MAX_CALLOUT_NAMES}
                />
                {overBudget.length === 1 ? " has" : " have"} too many values to
                post-stratify alongside your other dimensions in some assignment
                queries.{" "}
                <Link href={getPostStratificationPath(datasource.id)}>
                  Reorder dimensions
                </Link>{" "}
                <Tooltip
                  content={`${overBudget.length > MAX_CALLOUT_NAMES ? `Too many values: ${overBudget.map((r) => r.name).join(", ")}. ` : ""}Post-stratification is limited to ${MAX_PRECOMPUTED_DIMENSION_CELLS.toLocaleString()} cells: the number of values of each dimension (plus one for other values) multiplied together, times the number of variations. This assumes 2 variations, so experiments with more fit fewer dimensions. When dimensions don't all fit, the ones last in the post-stratification order are dropped first.`}
                >
                  <span
                    tabIndex={0}
                    role="img"
                    aria-label="More information about the post-stratification limit"
                  >
                    <PiInfo
                      color="var(--color-text-low)"
                      style={{ verticalAlign: "middle" }}
                    />
                  </span>
                </Tooltip>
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
                    field="typeLabel"
                    help="Exposure Dimensions are columns in your experiment assignment queries, captured at exposure. Only these can be used for post-stratification. SQL Dimensions are separate queries joined by identifier type."
                  >
                    Type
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
                      <Link
                        href={getDimensionDetailPath(
                          datasource.id,
                          row.dimension,
                        )}
                      >
                        <TruncatedText text={row.name} maxWidth={320} />
                      </Link>
                    </TableCell>
                    <TableCell>{row.typeLabel}</TableCell>
                    <TableCell>
                      <IdentifierTypeBadges types={row.identifierTypes} />
                    </TableCell>
                    <TableCell justify="center">
                      {!precomputeOffForOrg &&
                      row.postStratifiedExposureQueryIds.length ? (
                        <QueryCoverage
                          label="Post-stratification"
                          used={row.postStratifiedExposureQueryIds}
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
                        (row.type === "exposure" ? (
                          <PrecomputeCoverageCell
                            coverage={getPrecomputeCoverage({
                              row,
                              settings: datasource.settings,
                              hasIncrementalRefresh,
                            })}
                            all={row.exposureQueryIds}
                            queryList={queryList}
                            withoutValuesFix={
                              hasIncrementalRefresh
                                ? "Add values or save Edit Pre-Compute"
                                : supportsPipeline
                                  ? "Add values or turn on incremental refresh"
                                  : "Add values"
                            }
                          />
                        ) : hasPipeline ? (
                          <Flex
                            role="img"
                            aria-label="Pre-computed"
                            display="inline-flex"
                          >
                            <PiCheck />
                          </Flex>
                        ) : (
                          <Tooltip content={SQL_PRECOMPUTE_PAUSED}>
                            <Flex
                              tabIndex={0}
                              role="img"
                              aria-label={`Pre-compute: ${SQL_PRECOMPUTE_PAUSED}`}
                              display="inline-flex"
                            >
                              <NotRunningIcon />
                            </Flex>
                          </Tooltip>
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
  if (!canEdit && !canDelete && !canManage) return null;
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

function NameList({
  names,
  max = Infinity,
}: {
  names: string[];
  max?: number;
}) {
  const shown = names.length > max ? names.slice(0, max) : names;
  const more = names.length - shown.length;
  return (
    <>
      {shown.map((name, i) => (
        <Fragment key={name}>
          {i > 0 && (i === shown.length - 1 && !more ? " and " : ", ")}
          <Text weight="semibold">{name}</Text>
        </Fragment>
      ))}
      {more > 0 && ` and ${more} more`}
    </>
  );
}

function PrecomputeCoverageCell({
  coverage,
  all,
  queryList,
  withoutValuesFix,
}: {
  coverage: PrecomputeCoverage;
  all: string[];
  queryList: (ids: string[]) => string;
  withoutValuesFix: string;
}) {
  const { precomputed, withoutValues, overBudget, notPostStratified } =
    coverage;
  const has = (ids: string[]) => (ids.length === 1 ? "has" : "have");
  return (
    <QueryCoverage
      label="Pre-compute"
      used={precomputed}
      all={all}
      description={() =>
        [
          precomputed.length
            ? `Pre-computed in ${queryList(precomputed)}.`
            : "",
          withoutValues.length
            ? `Not pre-computed in ${queryList(withoutValues)}, which ${has(withoutValues)} no saved values. ${withoutValuesFix} to pre-compute it there.`
            : "",
          overBudget.length
            ? `Not pre-computed in ${queryList(overBudget)}, where it doesn't fit within the ${MAX_PRECOMPUTED_DIMENSION_CELLS.toLocaleString()}-cell post-stratification limit.`
            : "",
          notPostStratified.length
            ? `Not pre-computed in ${queryList(notPostStratified)}, where it isn't post-stratified.`
            : "",
        ]
          .filter(Boolean)
          .join(" ")
      }
    />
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
        {!used.length ? (
          <NotRunningIcon />
        ) : unused.length ? (
          <Text color="text-low">{`${used.length} of ${all.length} ${all.length === 1 ? "query" : "queries"}`}</Text>
        ) : (
          <PiCheck />
        )}
      </Flex>
    </Tooltip>
  );
}

// Saved as pre-computed, but not running anywhere
function NotRunningIcon() {
  return <PiWarningFill style={{ color: "var(--amber-11)" }} />;
}
