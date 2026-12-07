import { Fragment, useMemo, useState } from "react";
import { useRouter } from "next/router";
import { Box, Flex, VisuallyHidden } from "@radix-ui/themes";
import { PiCheck } from "react-icons/pi";
import { MAX_PRECOMPUTED_DIMENSION_CELLS } from "shared/experiments";
import { DimensionInterface } from "shared/types/dimension";
import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import { envAllowsCreatingDimensions, hasFileConfig } from "@/services/env";
import { useSearch } from "@/services/search";
import {
  datasourceHasWritablePipeline,
  getIsExperimentIncludedInIncrementalRefresh,
} from "@/services/experiments";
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
import LabelWithHelp from "@/ui/LabelWithHelp";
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
  const orgSettings = useOrgSettings();
  const permissionsUtil = usePermissionsUtil();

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
          There was an error loading the list of dimensions. Reload the page, or
          contact your admin if it keeps happening.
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
        <Callout status="info" mt="3">
          {datasources.length ? (
            <>
              None of your Data Sources support dimensions.{" "}
              <DocLink docSection="dimensions">View docs</DocLink>
            </>
          ) : (
            <>
              <Link href="/datasources">Add a Data Source</Link> to create
              dimensions.
            </>
          )}
        </Callout>
      </Box>
    );
  }

  const exposureQueries = datasource.settings.queries?.exposure ?? [];
  const isManagedWarehouse = datasource.type === "growthbook_clickhouse";

  const hasPrecomputeFeature = hasCommercialFeature("precomputed-dimensions");
  // A missing setting counts as off, to match the snapshot code
  const precomputeOffForOrg =
    !hasPrecomputeFeature ||
    orgSettings?.disablePrecomputedDimensions !== false;
  const canEditPrecompute =
    !hasFileConfig() && !precomputeOffForOrg && rows.length > 0;
  const canEditColumns =
    canEditPrecompute &&
    permissionsUtil.canUpdateDataSourceSettings(datasource);
  const hasPipeline = datasourceHasWritablePipeline(
    datasource,
    hasCommercialFeature("pipeline-mode"),
  );
  const canEditPipeline =
    !!datasource.properties?.supportsWritingTables &&
    hasCommercialFeature("pipeline-mode");
  const orgCanCreateDimensions =
    !hasFileConfig() || envAllowsCreatingDimensions();
  const addButton = !orgCanCreateDimensions ? null : (
    <Tooltip
      content="You don't have permission to add dimensions."
      enabled={!permissionsUtil.canCreateDimension({})}
    >
      <Flex
        display="inline-flex"
        tabIndex={permissionsUtil.canCreateDimension({}) ? undefined : 0}
      >
        <Button
          disabled={!permissionsUtil.canCreateDimension({})}
          onClick={() => setDimensionForm({ datasource: datasource.id })}
        >
          Add dimension
        </Button>
      </Flex>
    </Tooltip>
  );
  const overBudget = rows.filter((r) => r.overBudgetExposureQueryIds.length);
  // Pre-computed dimensions outside post-stratification run their own queries
  // on each update unless incremental refresh covers new experiments. Derived
  // settings mirror how experiments run today, so only confirmed ones warn.
  const costlyCount =
    !datasource.settings?.exposureDimensionSettingsConfirmed ||
    getIsExperimentIncludedInIncrementalRefresh(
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

  const postStratificationCount = rows.filter(
    (r) => r.postStratificationExposureQueryIds.length,
  ).length;
  const precomputeCount = precomputeOffForOrg
    ? 0
    : rows.filter((r) => r.precompute).length;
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
        />
      )}
      {editingPrecompute && (
        <EditPrecomputeModal
          datasource={datasource}
          rows={rows}
          canEditColumns={canEditColumns}
          hasPipeline={hasPipeline}
          close={() => setEditingPrecompute(false)}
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
              {(canEditPrecompute || canEditPipeline) && (
                <DropdownMenu
                  trigger={<MoreMenuTrigger label="More options" size="lg" />}
                  menuPlacement="end"
                >
                  {canEditPrecompute && (
                    <DropdownMenuItem
                      onClick={() => setEditingPrecompute(true)}
                    >
                      Edit Pre-Compute
                    </DropdownMenuItem>
                  )}
                  {canEditPipeline && (
                    <DropdownMenuItem
                      onClick={() => {
                        router.push(`/datasources/${datasource.id}#settings`);
                      }}
                    >
                      Change Pipeline
                    </DropdownMenuItem>
                  )}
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
                onChange={setDatasource}
                confirmMessage={null}
              />
            </Box>
          )}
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
            leftButton={null}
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
                {overBudget.map((r, i) => (
                  <Fragment key={r.id}>
                    {i > 0 && (i === overBudget.length - 1 ? " and " : ", ")}
                    <Text weight="semibold" mono>
                      {r.name}
                    </Text>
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
                    endAdornment={
                      <Box ml="1">
                        <LabelWithHelp
                          label={<VisuallyHidden>Source</VisuallyHidden>}
                          help="Assignment Query dimensions are columns in your experiment assignment query, captured at exposure. Only these can be used for post-stratification. SQL dimensions are separate queries joined by unit."
                        />
                      </Box>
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
                  return (
                    <TableRow key={row.id}>
                      <TableCell>
                        <TruncatedText text={row.name} maxWidth={320} />
                      </TableCell>
                      <TableCell>{row.sourceLabel}</TableCell>
                      <TableCell>
                        <IdentifierTypeBadges types={row.identifierTypes} />
                      </TableCell>
                      <TableCell justify="center">
                        {row.postStratificationExposureQueryIds.length ? (
                          <PostStratificationStatus
                            used={row.postStratificationExposureQueryIds}
                            all={row.exposureQueryIds}
                            queryList={queryList}
                          />
                        ) : null}
                      </TableCell>
                      <TableCell justify="center">
                        {row.precompute && !precomputeOffForOrg && (
                          <Flex
                            role="img"
                            aria-label="Pre-computed"
                            display="inline-flex"
                          >
                            <PiCheck />
                          </Flex>
                        )}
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
    ? !dimension.managedBy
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
        role="img"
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
