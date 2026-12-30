import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { flushSync } from "react-dom";
import { date, datetime } from "shared/dates";
import { isProjectListValidForProject } from "shared/util";
import {
  getFactMetricPrimaryFactTableId,
  getMetricLink,
  isFactMetricId,
} from "shared/experiments";
import { FactMetricInterface } from "shared/types/fact-table";
import { useRouter } from "next/router";
import { useGrowthBook } from "@growthbook/growthbook-react";
import { Box, Flex } from "@radix-ui/themes";
import { FaArchive } from "react-icons/fa";
import { startCase } from "lodash";
import SortedTags from "@/components/Tags/SortedTags";
import {
  tagFilterOnClick,
  tagLinkProps,
  useAddComputedFields,
  useSearch,
} from "@/services/search";
import LoadingOverlay from "@/components/LoadingOverlay";
import { useDefinitions } from "@/services/DefinitionsContext";
import Field from "@/components/Forms/Field";
import { DocLink } from "@/components/DocLink";
import { useUser } from "@/services/UserContext";
import { envAllowsCreatingMetrics } from "@/services/env";
import {
  DropdownMenu,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  MoreMenuTrigger,
  ROW_MENU_COLUMN_WIDTH,
  RowMenuTrigger,
} from "@/ui/DropdownMenu";
import { useAuth } from "@/services/auth";
import { pluralize } from "@/services/factTableColumns";
import AutoGenerateMetricsModal from "@/components/AutoGenerateMetricsModal";
import AutoGenerateMetricsButton from "@/components/AutoGenerateMetricsButton";
import {
  OfficialCell,
  OfficialColumnHeader,
  hasOfficialItem,
  officialNameCellStyle,
} from "@/components/OfficialBadgeColumn";
import Tooltip from "@/ui/Tooltip";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import CustomMarkdown from "@/components/Markdown/CustomMarkdown";
import {
  MetricModal,
  MetricModalState,
} from "@/components/FactTables/NewMetricModal";
import SearchFilterRow from "@/components/Search/SearchFilterRow";
import MetricSearchFilters from "@/components/Search/MetricSearchFilters";
import PremiumCallout from "@/ui/PremiumCallout";
import { useDemoDataSourceProject } from "@/hooks/useDemoDataSourceProject";
import useFactMetricFlow from "@/hooks/useFactMetricFlow";
import Text from "@/ui/Text";
import Callout from "@/ui/Callout";
import Button from "@/ui/Button";
import { FilterHeading, FilterItem } from "@/components/Search/SearchFilters";
import { useMetricUsage } from "@/hooks/useMetricUsage";
import MetricForm from "@/components/Metrics/MetricForm";
import AddMetricToGroupsModal from "@/components/Metrics/AddMetricToGroupsModal";
import useOrgSettings from "@/hooks/useOrgSettings";
import {
  isMergeAggregationMetric,
  REST_API_ONLY_EDIT_MESSAGE,
} from "@/services/factMetrics";
import Table, {
  TableHeader,
  TableBody,
  TableRow,
  TableColumnHeader,
  TableCell,
} from "@/ui/Table";

const SORT_OPTIONS = [
  { field: "name", dir: 1, label: "Name" },
  { field: "usageCount", dir: -1, label: "Most used", needsUsage: true },
  { field: "lastUsed", dir: -1, label: "Recently used", needsUsage: true },
  { field: "dateCreated", dir: -1, label: "Newest" },
  { field: "dateUpdated", dir: -1, label: "Last updated" },
] as const;

function MetricRowMenu({
  metric,
  onAddToGroups,
}: {
  metric: MetricTableItem;
  onAddToGroups?: () => void;
}) {
  const [open, setOpen] = useState(false);

  const canDuplicate =
    !!metric.onDuplicate && envAllowsCreatingMetrics() && metric.canDuplicate;
  const canEditMenu =
    metric.canEdit &&
    !metric.archived &&
    !metric.editDisabledReason &&
    !!metric.onEdit;
  const canShowDisabledEdit =
    metric.canEdit && !metric.archived && !!metric.editDisabledReason;
  const canArchive = metric.canEdit && !!metric.onArchive;
  const canDelete = metric.canDelete && !!metric.onDelete;

  if (
    !canDuplicate &&
    !canEditMenu &&
    !canShowDisabledEdit &&
    !canArchive &&
    !canDelete &&
    !onAddToGroups
  ) {
    return null;
  }

  return (
    <DropdownMenu
      trigger={<RowMenuTrigger label={`Actions for ${metric.name}`} />}
      open={open}
      onOpenChange={setOpen}
      menuPlacement="end"
    >
      <DropdownMenuGroup>
        {(canEditMenu || canShowDisabledEdit) && (
          <DropdownMenuItem
            onClick={() => {
              setOpen(false);
              metric.onEdit?.();
            }}
            disabled={!!metric.editDisabledReason}
          >
            <Tooltip
              content={metric.editDisabledReason}
              enabled={!!metric.editDisabledReason}
            >
              <span>Edit</span>
            </Tooltip>
          </DropdownMenuItem>
        )}
        {canDuplicate && (
          <DropdownMenuItem
            onClick={() => {
              setOpen(false);
              metric.onDuplicate?.();
            }}
            disabled={!!metric.editDisabledReason}
          >
            <Tooltip
              content={metric.editDisabledReason}
              enabled={!!metric.editDisabledReason}
            >
              <span>Duplicate</span>
            </Tooltip>
          </DropdownMenuItem>
        )}
        {onAddToGroups && (
          <DropdownMenuItem
            onClick={() => {
              setOpen(false);
              onAddToGroups();
            }}
          >
            Add to Metric Groups…
          </DropdownMenuItem>
        )}
        {canArchive && (
          <DropdownMenuItem
            onClick={async () => {
              setOpen(false);
              await metric.onArchive?.(!metric.archived);
            }}
          >
            {metric.archived ? "Unarchive" : "Archive"}
          </DropdownMenuItem>
        )}
      </DropdownMenuGroup>
      {canDelete && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem
              color="red"
              confirmation={{
                confirmationTitle: "Delete Metric",
                cta: "Delete",
                submit: async () => {
                  await metric.onDelete?.();
                },
                closeDropdown: () => setOpen(false),
              }}
            >
              Delete
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </>
      )}
    </DropdownMenu>
  );
}

export interface MetricTableItem {
  id: string;
  managedBy: "" | "api" | "config" | "admin" | "dbt";
  name: string;
  description?: string;
  type: string;
  tags: string[];
  projects: string[];
  owner: string;
  isRatio: boolean;
  datasource: string;
  dateUpdated: Date | null;
  dateCreated: Date | null;
  archived: boolean;
  canEdit: boolean;
  canDuplicate: boolean;
  canDelete: boolean;
  editDisabledReason?: string;
  onArchive?: (desiredState: boolean) => Promise<void>;
  onDuplicate?: () => void;
  onEdit?: () => void;
  onDelete?: () => Promise<void>;
}

export function useCombinedMetrics({
  setMetricModalProps,
  onDuplicateFactMetric,
  onEditFactMetric,
  afterArchive,
}: {
  // Still the legacy-metric edit/duplicate mechanism (opens MetricForm via
  // the modal state) - not a stand-in for "does this caller want row
  // actions" anymore now that fact metrics navigate instead of using it.
  setMetricModalProps?: (props: MetricModalState) => void;
  // Open the caller's fact metric flow (useFactMetricFlow).
  onDuplicateFactMetric?: (metric: FactMetricInterface) => void;
  onEditFactMetric?: (metric: FactMetricInterface) => void;
  afterArchive?: (id: string, archived: boolean) => void;
}): MetricTableItem[] {
  const {
    _metricsIncludingArchived: inlineMetrics,
    _factMetricsIncludingArchived: factMetrics,
    mutateDefinitions,
    getFactTableById,
  } = useDefinitions();

  const permissionsUtil = usePermissionsUtil();

  const { apiCall } = useAuth();

  const combinedMetrics = [
    ...inlineMetrics.map((m) => {
      const canDuplicate = permissionsUtil.canCreateMetric({
        // Don't pass in managedBy as we allow non-admins to duplicate official metrics - the duplicated metric will be non-official
        projects: m.projects,
      });
      let canEdit = permissionsUtil.canUpdateMetric(m, {});
      let canDelete = permissionsUtil.canDeleteMetric(m);

      // Additional check if managed by api or config
      if (m.managedBy && ["api", "config"].includes(m.managedBy)) {
        canEdit = false;
        canDelete = false;
      }

      const item: MetricTableItem = {
        id: m.id,
        managedBy: m.managedBy || "",
        archived: m.status === "archived",
        datasource: m.datasource || "",
        dateUpdated: m.dateUpdated,
        dateCreated: m.dateCreated,
        name: m.name,
        owner: m.owner || "",
        projects: m.projects || [],
        tags: m.tags || [],
        type: m.type,
        isRatio: !!m.denominator,
        canDuplicate,
        canEdit,
        canDelete,
        onArchive: canEdit
          ? async (desiredState) => {
              const newStatus = desiredState ? "archived" : "active";
              await apiCall(`/metric/${m.id}`, {
                method: "PUT",
                body: JSON.stringify({
                  status: newStatus,
                }),
              });

              mutateDefinitions();

              if (afterArchive) {
                afterArchive(m.id, desiredState);
              }
            }
          : undefined,
        onDuplicate:
          canDuplicate && setMetricModalProps
            ? () =>
                setMetricModalProps({
                  mode: "duplicate",
                  currentMetric: {
                    ...m,
                    name: m.name + " (copy)",
                    // If managedBy is admin, only copy that over if the user has the ManageOfficialResources policy
                    managedBy:
                      m.managedBy === "admin" &&
                      permissionsUtil.canCreateOfficialResources(m)
                        ? "admin"
                        : "",
                  },
                })
            : undefined,
        onEdit:
          canEdit && setMetricModalProps
            ? () =>
                setMetricModalProps({
                  mode: "edit",
                  currentMetric: m,
                })
            : undefined,
        onDelete: canDelete
          ? async () => {
              await apiCall(`/metric/${m.id}`, {
                method: "DELETE",
              });

              mutateDefinitions();
            }
          : undefined,
      };
      return item;
    }),
    ...factMetrics.map((m) => {
      // Match /fact-metrics/new: the copy gets its fact table's Projects.
      const seedTable = getFactTableById(getFactMetricPrimaryFactTableId(m));
      const canDuplicate = permissionsUtil.canCreateFactMetric({
        projects: seedTable ? seedTable.projects || [] : m.projects,
      });
      let canEdit = permissionsUtil.canUpdateFactMetric(m, {});
      let canDelete = permissionsUtil.canDeleteFactMetric(m);

      if (m.managedBy && ["admin", "api", "dbt"].includes(m.managedBy)) {
        canEdit = false;
        canDelete = false;
      }

      const item: MetricTableItem = {
        id: m.id,
        managedBy: m.managedBy || "",
        archived: !!m.archived,
        datasource: m.datasource,
        dateUpdated: m.dateUpdated,
        dateCreated: m.dateCreated,
        name: m.name,
        description: m.description,
        owner: m.owner,
        projects: m.projects || [],
        tags: m.tags || [],
        isRatio: m.metricType === "ratio",
        type: m.metricType,
        canDuplicate,
        canEdit,
        canDelete,
        editDisabledReason: isMergeAggregationMetric(m)
          ? REST_API_ONLY_EDIT_MESSAGE
          : undefined,
        onArchive: canEdit
          ? async (archivedState) => {
              await apiCall(`/fact-metrics/${m.id}`, {
                method: "PUT",
                body: JSON.stringify({
                  archived: archivedState,
                }),
              });

              mutateDefinitions();

              if (afterArchive) {
                afterArchive(m.id, archivedState);
              }
            }
          : undefined,
        onDuplicate:
          canDuplicate && onDuplicateFactMetric
            ? () => onDuplicateFactMetric(m)
            : undefined,
        onEdit:
          canEdit && onEditFactMetric ? () => onEditFactMetric(m) : undefined,
        onDelete: canDelete
          ? async () => {
              await apiCall(`/fact-metrics/${m.id}`, {
                method: "DELETE",
              });

              mutateDefinitions();
            }
          : undefined,
      };
      return item;
    }),
  ];

  return combinedMetrics;
}

const MetricsList = (): React.ReactElement => {
  const [modalData, setModalData] = useState<MetricModalState | null>(null);
  const [showLegacyForm, setShowLegacyForm] = useState(false);
  const [metricToGroup, setMetricToGroup] = useState<MetricTableItem | null>(
    null,
  );

  const [showAutoGenerateMetricsModal, setShowAutoGenerateMetricsModal] =
    useState(false);

  const {
    getDatasourceById,
    mutateDefinitions,
    getProjectById,
    metricGroups,
    project,
    metrics: legacyMetrics,
    ready,
  } = useDefinitions();
  const { getOwnerDisplay } = useUser();
  const { demoDataSourceId } = useDemoDataSourceProject();

  const router = useRouter();
  const permissionsUtil = usePermissionsUtil();
  const settings = useOrgSettings();
  const { disableLegacyMetricCreation } = settings;

  const [showArchived, setShowArchived] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const factMetricFlow = useFactMetricFlow("blank-state");
  const combinedMetrics = useCombinedMetrics({
    setMetricModalProps: setModalData,
    onDuplicateFactMetric: (m) => factMetricFlow.open({ duplicate: m }),
    onEditFactMetric: (m) => factMetricFlow.edit(m),
  });

  const {
    enabled: usageEnabled,
    usage,
    error: usageError,
    mutate: mutateUsage,
  } = useMetricUsage({ refetchOnMount: true });

  const showOfficial = hasOfficialItem(combinedMetrics);
  const nameCellStyle = showOfficial ? officialNameCellStyle : undefined;
  const metrics = useAddComputedFields(
    combinedMetrics,
    (m) => ({
      projectNames: m.projects.map((p) => getProjectById(p)?.name || p),
      datasourceName: m.datasource
        ? getDatasourceById(m.datasource)?.name || "Unknown"
        : "None",
      datasourceDescription: m.datasource
        ? getDatasourceById(m.datasource)?.description || undefined
        : undefined,
      ownerName: getOwnerDisplay(m.owner),
      // Left undefined until usage loads, so the Usage cell stays empty.
      usageCount: usage ? (usage.get(m.id)?.usageCount ?? 0) : undefined,
      lastUsed: usage?.get(m.id)?.lastUsed ?? undefined,
    }),
    [getDatasourceById, getOwnerDisplay, usage],
  );
  const filteredMetrics = project
    ? metrics.filter((m) => isProjectListValidForProject(m.projects, project))
    : metrics;

  const hasLegacyMetrics = legacyMetrics.some(
    (f) =>
      isProjectListValidForProject(f.projects, project) &&
      f.datasource !== demoDataSourceId,
  ); // Don't factor in demo datasource metrics

  const canCreateLegacyMetric =
    !disableLegacyMetricCreation &&
    permissionsUtil.canCreateMetric({ projects: project ? [project] : [] });
  // Orgs that already have legacy metrics can keep making them, but only as
  // an explicit choice next to the fact metric flow.
  const showLegacyOption = canCreateLegacyMetric && hasLegacyMetrics;

  //searching:
  const filterResults = useCallback(
    (items: typeof filteredMetrics) => {
      if (!showArchived) {
        items = items.filter((m) => {
          return !m.archived;
        });
      }
      return items;
    },
    [showArchived],
  );
  const {
    items,
    searchInputProps,
    isFiltered,
    syntaxFilters,
    setSearchValue,
    sort,
    isRelevanceSortActive,
    setSort,
    SortableTableColumnHeader,
    pagination,
  } = useSearch({
    items: filteredMetrics,
    defaultSortField: "name",
    // Plain values for missing ones, so they sort as unused / oldest.
    defaultMappings: { usageCount: 0, lastUsed: "", dateCreated: "" },
    localStorageKey: "metrics",
    searchFields: ["name^3", "description"],
    updateSearchQueryOnChange: true,
    searchTermFilters: {
      is: (item) => {
        const is: string[] = [item.type];
        if (item.archived) is.push("archived");
        if (item.managedBy) is.push("official");
        if (isFactMetricId(item.id)) is.push("fact");
        return is;
      },
      has: (item) => {
        const has: string[] = [];
        if (item.projects?.length) has.push("project", "projects");
        if (item.tags?.length) has.push("tag", "tags");
        if (item.datasource) has.push("datasource");
        return has;
      },
      created: (item) => (item.dateCreated ? new Date(item.dateCreated) : null),
      updated: (item) => (item.dateUpdated ? new Date(item.dateUpdated) : null),
      name: (item) => item.name,
      description: (item) => item.description,
      id: (item) => item.id,
      owner: (item) => [item.owner, item.ownerName],
      type: (item) => {
        if (item.isRatio) return "ratio";
        if (["binomial", "proportion"].includes(item.type))
          return ["binomial", "proportion"];
        if (["duration", "revenue"].includes(item.type))
          return ["mean", item.type];
        if (["mean", "count"].includes(item.type)) return ["mean", "count"];
        return item.type;
      },
      tag: (item) => item.tags,
      project: (item) => [...item.projectNames, ...item.projects],
      datasource: (item) => [item.datasource, item.datasourceName],
    },
    filterResults,
    pageSize: 20,
  });
  // The flag reads false until flags load, so wait before dropping a saved sort.
  const flagsReady = useGrowthBook()?.ready ?? false;
  // A usage sort persisted while the flag was on has no column or menu now.
  useEffect(() => {
    if (
      flagsReady &&
      !usageEnabled &&
      SORT_OPTIONS.some((o) => "needsUsage" in o && o.field === sort.field)
    ) {
      setSort({ field: "name", dir: 1 });
    }
  }, [flagsReady, usageEnabled, sort.field, setSort]);
  // A search term orders by relevance, so no sort option applies.
  const activeSort = isRelevanceSortActive
    ? undefined
    : SORT_OPTIONS.find((o) => o.field === sort.field && o.dir === sort.dir);
  // watch to see if we should include archived features or not:
  useEffect(() => {
    const isArchivedFilter = syntaxFilters.some(
      (filter) =>
        filter.field === "is" &&
        !filter.negated &&
        filter.values.includes("archived"),
    );
    setShowArchived(isArchivedFilter);
  }, [syntaxFilters]);

  if (!ready) {
    return <LoadingOverlay />;
  }

  const closeModal = () => {
    setModalData(null);
  };

  return (
    <Box>
      {metricToGroup && (
        <AddMetricToGroupsModal
          metric={metricToGroup}
          close={() => setMetricToGroup(null)}
        />
      )}
      {modalData ? (
        <MetricModal {...modalData} close={closeModal} source="blank-state" />
      ) : null}
      {factMetricFlow.modal}
      {showLegacyForm && (
        <MetricForm
          current={{ projects: project ? [project] : [] }}
          edit={false}
          header="New Legacy SQL Metric"
          source="metrics-list-legacy"
          onClose={() => setShowLegacyForm(false)}
        />
      )}
      {showAutoGenerateMetricsModal && (
        <AutoGenerateMetricsModal
          source="metric-index-page"
          setShowAutoGenerateMetricsModal={setShowAutoGenerateMetricsModal}
          mutate={mutateDefinitions}
        />
      )}
      <Flex
        className="filters md-form"
        mb="3"
        align="center"
        gap="3"
        wrap="wrap"
      >
        <Text>
          Define what constitutes success and failure for your organization.{" "}
          <DocLink docSection="metrics">View Docs</DocLink>
        </Text>
        <Box style={{ flex: 1 }} />
        {envAllowsCreatingMetrics() ? (
          <Flex gap="2" align="center">
            <AutoGenerateMetricsButton
              setShowAutoGenerateMetricsModal={setShowAutoGenerateMetricsModal}
            />
            {factMetricFlow.createButton()}
            {showLegacyOption && (
              // Legacy creation stays possible for orgs that already use
              // it, tucked behind this menu and a confirmation.
              <DropdownMenu
                trigger={
                  <MoreMenuTrigger label="More metric options" size="lg" />
                }
                menuPlacement="end"
              >
                <DropdownMenuItem
                  confirmation={{
                    confirmationTitle: "Create a Legacy SQL Metric?",
                    cta: "Continue with legacy SQL metric",
                    ctaColor: "violet",
                    submit: () => setShowLegacyForm(true),
                    getConfirmationContent: async (close) => (
                      <Flex direction="column" gap="2">
                        <Text as="p" mb="0">
                          Legacy SQL metrics are no longer the recommended way
                          to define metrics. Fact Metrics support more metric
                          types, reuse shared fact tables, and run faster
                          queries.
                        </Text>
                        <Text as="p" mb="0">
                          If needed, create a fact table first.
                        </Text>
                        {factMetricFlow.createButton(
                          {},
                          {
                            variant: "ghost",
                            children: "Create a Fact Metric instead",
                          },
                          // Unmount the focus trap before opening the legacy portal.
                          () => flushSync(close),
                        )}
                      </Flex>
                    ),
                  }}
                >
                  Add legacy SQL metric…
                </DropdownMenuItem>
              </DropdownMenu>
            )}
          </Flex>
        ) : null}
      </Flex>
      <Box mt="4">
        <CustomMarkdown page={"metricList"} />
      </Box>
      <SearchFilterRow
        mb="3"
        search={
          <Box className="relative">
            <Field
              size="legacy"
              placeholder="Search..."
              type="search"
              {...searchInputProps}
            />
          </Box>
        }
        filters={
          <Flex gap="5" align="center">
            <MetricSearchFilters
              combinedMetrics={combinedMetrics}
              searchInputProps={searchInputProps}
              setSearchValue={setSearchValue}
              syntaxFilters={syntaxFilters}
            />
            {usageEnabled ? (
              <DropdownMenu
                trigger={FilterHeading({
                  // Labels imply a direction, so match both; a header sort shows plain "sort"
                  heading: activeSort ? `sort: ${activeSort.label}` : "sort",
                  open: sortOpen,
                })}
                open={sortOpen}
                onOpenChange={setSortOpen}
              >
                {SORT_OPTIONS.map((o) => (
                  <DropdownMenuItem
                    key={o.field}
                    onClick={() => setSort({ field: o.field, dir: o.dir })}
                  >
                    <FilterItem item={o.label} exists={o === activeSort} />
                  </DropdownMenuItem>
                ))}
              </DropdownMenu>
            ) : null}
          </Flex>
        }
      />
      {metrics.length > 4 && !metricGroups.length ? (
        <PremiumCallout
          commercialFeature="metric-groups"
          dismissible={true}
          id="metrics-list-metric-group-promo"
          docSection="metricGroups"
          mb="2"
        >
          <strong>Metric Groups</strong> help you organize and manage your
          metrics at scale.
        </PremiumCallout>
      ) : null}
      {usageEnabled && usageError ? (
        <Callout
          status="error"
          size="sm"
          contentAlign="center"
          mb="2"
          action={
            <Button
              color="inherit"
              variant="soft"
              onClick={() => mutateUsage()}
            >
              Retry
            </Button>
          }
        >
          Couldn&apos;t load how many experiments use each metric.
        </Callout>
      ) : null}
      <Table variant="list" stickyHeader roundedCorners className="appbox">
        <TableHeader>
          <TableRow>
            {showOfficial ? <OfficialColumnHeader /> : null}
            <SortableTableColumnHeader field="name" style={nameCellStyle}>
              Metric Name
            </SortableTableColumnHeader>
            <SortableTableColumnHeader field="type">
              Type
            </SortableTableColumnHeader>
            <TableColumnHeader>Projects</TableColumnHeader>
            <TableColumnHeader>Tags</TableColumnHeader>
            <SortableTableColumnHeader
              field="dateUpdated"
              className="d-none d-md-table-cell"
            >
              Last Updated
            </SortableTableColumnHeader>
            {usageEnabled ? (
              <SortableTableColumnHeader field="usageCount">
                Usage
              </SortableTableColumnHeader>
            ) : null}
            <TableColumnHeader />
            <TableColumnHeader style={{ width: ROW_MENU_COLUMN_WIDTH }} />
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((metric) => {
            const usageDetails = [
              metric.lastUsed
                ? `Last used ${date(metric.lastUsed)}`
                : metric.usageCount
                  ? "Not analyzed yet"
                  : "Not used in any experiment",
              ...(metric.dateCreated
                ? [`Created ${date(metric.dateCreated)}`]
                : []),
            ].join(" · ");
            return (
              <TableRow
                key={metric.id}
                onClick={(e) => {
                  // If clicking on a link or button, default to browser behavior
                  if (
                    e.target instanceof HTMLElement &&
                    e.target.closest("a, button")
                  ) {
                    return;
                  }

                  // If cmd/ctrl/shift+click, open in new tab
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) {
                    window.open(getMetricLink(metric.id), "_blank");
                    return;
                  }

                  // Otherwise, navigate to the metric
                  e.preventDefault();
                  router.push(getMetricLink(metric.id));
                }}
                style={{
                  cursor: "pointer",
                  color: metric.archived ? "var(--gray-11)" : undefined,
                }}
              >
                {showOfficial ? (
                  <OfficialCell
                    type="metric"
                    managedBy={metric.managedBy || ""}
                  />
                ) : null}
                <TableCell style={nameCellStyle}>
                  <Link
                    href={getMetricLink(metric.id)}
                    style={{
                      color: metric.archived
                        ? "var(--gray-11)"
                        : "var(--gray-12)",
                    }}
                  >
                    {metric.name}
                  </Link>
                </TableCell>
                <TableCell>{startCase(metric.type)}</TableCell>
                <TableCell>
                  {metric.projectNames.length === 0
                    ? null
                    : metric.projectNames.join(", ")}
                </TableCell>
                <TableCell>
                  <SortedTags
                    tags={metric.tags ? Object.values(metric.tags) : []}
                    shouldShowEllipsis={true}
                    useFlex={true}
                    {...tagLinkProps("metrics")}
                    onTagClick={tagFilterOnClick(
                      searchInputProps.value,
                      setSearchValue,
                    )}
                  />
                </TableCell>
                <TableCell
                  title={datetime(metric.dateUpdated || "")}
                  className="d-none d-md-table-cell"
                >
                  {metric.managedBy === "config"
                    ? ""
                    : date(metric.dateUpdated || "")}
                </TableCell>
                {usageEnabled ? (
                  <TableCell>
                    {metric.usageCount === undefined ? null : (
                      <Tooltip content={usageDetails}>
                        <span
                          tabIndex={0}
                          aria-label={`${pluralize(metric.usageCount, "experiment")}. ${usageDetails}`}
                        >
                          {metric.usageCount}
                        </span>
                      </Tooltip>
                    )}
                  </TableCell>
                ) : null}
                <TableCell style={{ color: "var(--gray-11)" }}>
                  {metric.archived && (
                    <Tooltip content="Archived">
                      <span style={{ display: "inline-flex" }}>
                        <FaArchive />
                      </span>
                    </Tooltip>
                  )}
                </TableCell>
                <TableCell
                  justify="end"
                  style={{ width: ROW_MENU_COLUMN_WIDTH, cursor: "initial" }}
                  onClick={(e) => {
                    e.stopPropagation();
                  }}
                >
                  <MetricRowMenu
                    metric={metric}
                    onAddToGroups={
                      !metric.archived &&
                      !!metric.datasource &&
                      permissionsUtil.canUpdateMetricGroup()
                        ? () => setMetricToGroup(metric)
                        : undefined
                    }
                  />
                </TableCell>
              </TableRow>
            );
          })}

          {!items.length && isFiltered && (
            <TableRow>
              <TableCell
                colSpan={7 + Number(showOfficial) + Number(usageEnabled)}
                style={{ textAlign: "center" }}
              >
                No matching metrics
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      {pagination}
    </Box>
  );
};

export default MetricsList;
