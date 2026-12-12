import { useState, useCallback } from "react";
import { date, datetime } from "shared/dates";
import { SavedQuery } from "shared/validators";
import { blockHasFieldOfType } from "shared/enterprise";
import { isString } from "shared/util";
import { BiShow } from "react-icons/bi";
import Text from "@/ui/Text";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useSearch } from "@/services/search";
import Button from "@/components/Button";
import SqlExplorerModal from "@/components/SchemaBrowser/SqlExplorerModal";
import { useAllDashboards } from "@/hooks/useDashboards";
import Callout from "@/ui/Callout";
import Link from "@/ui/Link";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Tooltip from "@/ui/Tooltip";
import DashboardReferencesList from "@/components/SavedQueries/DashboardReferencesList";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  ROW_MENU_COLUMN_WIDTH,
  RowMenuTrigger,
} from "@/ui/DropdownMenu";

interface Props {
  savedQueries: SavedQuery[];
  mutate: () => void;
}

export default function SavedQueriesList({ savedQueries, mutate }: Props) {
  const { apiCall } = useAuth();
  const { getDatasourceById } = useDefinitions();
  const { dashboardsMap } = useAllDashboards();
  const permissionsUtil = usePermissionsUtil();
  const [selectedSavedQuery, setSelectedSavedQuery] = useState<
    SavedQuery | undefined
  >();
  const [showReferencesModal, setShowReferencesModal] = useState<number | null>(
    null,
  );

  const { items, isFiltered, SortableTableColumnHeader, clear, pagination } =
    useSearch({
      items: savedQueries,
      defaultSortField: "dateUpdated",
      localStorageKey: "savedqueries",
      searchFields: ["name^3", "sql"],
      pageSize: 20,
    });

  const handleDelete = useCallback(
    async (query: SavedQuery) => {
      await apiCall(`/saved-queries/${query.id}`, {
        method: "DELETE",
      });
      mutate();
    },
    [apiCall, mutate],
  );

  const handleEdit = useCallback((query: SavedQuery) => {
    setSelectedSavedQuery(query);
  }, []);

  const canEdit = useCallback(
    (query: SavedQuery) => {
      const datasource = getDatasourceById(query.datasourceId);
      return datasource
        ? permissionsUtil.canUpdateSqlExplorerQueries(datasource, {})
        : false;
    },
    [getDatasourceById, permissionsUtil],
  );

  const canDelete = useCallback(
    (query: SavedQuery) => {
      const datasource = getDatasourceById(query.datasourceId);
      return datasource
        ? permissionsUtil.canDeleteSqlExplorerQueries(datasource)
        : false;
    },
    [getDatasourceById, permissionsUtil],
  );

  return (
    <>
      {selectedSavedQuery && (
        <SqlExplorerModal
          close={() => {
            setSelectedSavedQuery(undefined);
          }}
          initial={selectedSavedQuery}
          id={selectedSavedQuery?.id}
          mutate={mutate}
          trackingEventModalSource="saved-queries-list"
        />
      )}

      {showReferencesModal !== null &&
        items[showReferencesModal] &&
        (() => {
          const selectedQuery = items[showReferencesModal];
          const activeIds = (selectedQuery.linkedDashboardIds || []).filter(
            (dashId) =>
              dashboardsMap
                .get(dashId)
                ?.blocks?.some(
                  (block) =>
                    blockHasFieldOfType(block, "savedQueryId", isString) &&
                    block.savedQueryId === selectedQuery.id,
                ),
          );
          const modalDashboards = activeIds
            .map((id) => dashboardsMap.get(id))
            .filter((d): d is NonNullable<typeof d> => d != null);
          return (
            <ModalStandard
              header={`'${selectedQuery.name}' References`}
              trackingEventModalType="show-saved-query-references"
              close={() => setShowReferencesModal(null)}
              open={true}
              closeCta="Close"
            >
              <Text as="p" mb="3">
                This saved query is referenced by the following dashboards.
              </Text>
              <DashboardReferencesList dashboards={modalDashboards} />
            </ModalStandard>
          );
        })()}

      {items.length > 0 ? (
        <div className="mt-3">
          <Table
            variant="list"
            stickyHeader
            roundedCorners
            scrollX
            stickyLastColumn
          >
            <TableHeader>
              <TableRow>
                <SortableTableColumnHeader field="name">
                  Name
                </SortableTableColumnHeader>
                <SortableTableColumnHeader field="datasourceId">
                  Data Source
                </SortableTableColumnHeader>
                <TableColumnHeader style={{ width: 100 }}>
                  Visualization
                </TableColumnHeader>
                <TableColumnHeader style={{ width: 100 }}>
                  Rows
                </TableColumnHeader>
                <TableColumnHeader>References</TableColumnHeader>
                <SortableTableColumnHeader
                  field="dateUpdated"
                  style={{ width: 150 }}
                >
                  Updated
                </SortableTableColumnHeader>
                <TableColumnHeader style={{ width: ROW_MENU_COLUMN_WIDTH }} />
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((query, i) => {
                const datasource = getDatasourceById(query.datasourceId);
                const datasourceName = datasource?.name || "Unknown";
                const linkedDashboardIds = query.linkedDashboardIds || [];
                const activeReferences = linkedDashboardIds.filter((dashId) =>
                  dashboardsMap
                    .get(dashId)
                    // Check that the link is still active for each dashboard
                    ?.blocks?.some(
                      (block) =>
                        blockHasFieldOfType(block, "savedQueryId", isString) &&
                        block.savedQueryId === query.id,
                    ),
                );
                const numReferences = activeReferences.length;
                const showEdit = canEdit(query);
                const showDelete = canDelete(query);

                return (
                  <TableRow key={query.id} align="start">
                    <TableCell>
                      <Link
                        href={`/sql-explorer/${query.id}`}
                        className="d-block"
                      >
                        {query.name}
                      </Link>
                    </TableCell>
                    <TableCell>{datasourceName}</TableCell>
                    <TableCell>
                      {query.dataVizConfig && query.dataVizConfig.length > 0
                        ? "Yes"
                        : "No"}
                    </TableCell>
                    <TableCell>{query.results?.results?.length || 0}</TableCell>
                    <TableCell
                      onClick={(e) => {
                        e.stopPropagation();
                      }}
                    >
                      {numReferences > 0 ? (
                        <Link
                          onClick={() => setShowReferencesModal(i)}
                          className="nowrap"
                        >
                          <BiShow /> {numReferences} reference
                          {numReferences === 1 ? "" : "s"}
                        </Link>
                      ) : (
                        <Tooltip content="No dashboards reference this saved query.">
                          <span
                            className="nowrap"
                            style={{
                              color: "var(--gray-10)",
                              cursor: "not-allowed",
                            }}
                          >
                            <BiShow /> 0 references
                          </span>
                        </Tooltip>
                      )}
                    </TableCell>
                    <TableCell title={datetime(query.dateUpdated)}>
                      {date(query.dateUpdated)}
                    </TableCell>
                    <TableCell
                      justify="end"
                      style={{ width: ROW_MENU_COLUMN_WIDTH }}
                    >
                      {showEdit || showDelete ? (
                        <DropdownMenu
                          trigger={
                            <RowMenuTrigger
                              label={`Actions for ${query.name}`}
                            />
                          }
                          menuPlacement="end"
                          variant="soft"
                        >
                          {showEdit && (
                            <DropdownMenuItem onClick={() => handleEdit(query)}>
                              Edit
                            </DropdownMenuItem>
                          )}
                          {showDelete && (
                            <>
                              {showEdit && <DropdownMenuSeparator />}
                              <DropdownMenuItem
                                color="red"
                                confirmation={{
                                  confirmationTitle: "Delete Saved Query",
                                  cta: "Delete",
                                  submit: () => handleDelete(query),
                                  getConfirmationContent: async () => {
                                    if (activeReferences.length === 0)
                                      return null;
                                    return (
                                      <div>
                                        <Callout
                                          status="warning"
                                          mb="2"
                                        >{`This saved query is in use by ${
                                          activeReferences.length
                                        } dashboard${
                                          activeReferences.length === 1
                                            ? ""
                                            : "s"
                                        }. If deleted, linked SQL Explorer blocks will lose their visualizations.`}</Callout>
                                        <ul>
                                          {activeReferences.map((dashId) => {
                                            const dashboard =
                                              dashboardsMap.get(dashId);
                                            if (!dashboard) return null;
                                            return (
                                              <li key={dashId}>
                                                <Link
                                                  href={
                                                    dashboard.experimentId
                                                      ? `/experiment/${dashboard.experimentId}#dashboards/${dashId}`
                                                      : `/product-analytics/dashboards/${dashId}`
                                                  }
                                                >
                                                  {dashboard.title}
                                                </Link>
                                              </li>
                                            );
                                          })}
                                        </ul>
                                      </div>
                                    );
                                  },
                                }}
                              >
                                Delete
                              </DropdownMenuItem>
                            </>
                          )}
                        </DropdownMenu>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {pagination}
        </div>
      ) : isFiltered ? (
        <div className="appbox p-4 text-center">
          <p>No saved queries match your search.</p>
          <Button onClick={clear} color="outline-primary">
            Clear search
          </Button>
        </div>
      ) : (
        <div className="appbox p-5 text-center">
          <h3>No Saved Queries Yet</h3>
          <p>
            Once you save queries from the SQL Explorer, they&apos;ll appear
            here for easy access.
          </p>
        </div>
      )}
    </>
  );
}
