import { ColumnInterface, FactTableInterface } from "shared/types/fact-table";
import { SDKConnectionInterface } from "shared/types/sdk-connection";
import { pluralize } from "shared/util";
import { Fragment, ReactNode, useState } from "react";
import {
  PiArrowClockwise,
  PiCaretRightBold,
  PiWarningFill,
} from "react-icons/pi";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import { useAddComputedFields, useSearch } from "@/services/search";
import { useDefinitions } from "@/services/DefinitionsContext";
import useColumnValueCounts from "@/hooks/useColumnValueCounts";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import Tooltip from "@/ui/Tooltip";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Badge from "@/ui/Badge";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import { TextField } from "@/ui/TextField";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import { getColumnRole } from "@/services/columnEditModel";
import {
  getColumnRoleLabels,
  getMatchingJsonFields,
  jsonFieldPath,
  ROLE_LABELS,
} from "@/services/factTableColumns";
import EditColumnModal from "./EditColumnModal";
import VirtualColumnModal from "./VirtualColumnModal";
import ColumnValues, {
  ColumnValuesPanel,
  useSdkConnectionsByKey,
} from "./ColumnValues";
import styles from "./FactTableDetailsPage.module.scss";

// Holds SDK keys wherever GrowthBook's event forwarders write events, so its
// values name SDK Connections
const SDK_KEY_COLUMN = "client_key";

export default function FactTableColumnsTab({
  factTable,
  canEdit,
  canLoadCounts,
  valueCounts,
}: {
  factTable: FactTableInterface;
  canEdit: boolean;
  canLoadCounts: boolean;
  valueCounts: ReturnType<typeof useColumnValueCounts>;
}) {
  const { apiCall } = useAuth();
  const { mutateDefinitions } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const [editOpen, setEditOpen] = useState<ColumnInterface | null>(null);
  const [newVirtualOpen, setNewVirtualOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // Virtual columns carry raw SQL, so they use the stricter gate
  const canManageVirtual =
    permissionsUtil.canManageFactTableVirtualColumn(factTable);

  async function refreshColumns() {
    setRefreshing(true);
    try {
      await apiCall(`/fact-tables/${factTable.id}?forceColumnRefresh=1`, {
        method: "PUT",
        body: JSON.stringify({}),
      });
      await mutateDefinitions();
    } finally {
      setRefreshing(false);
    }
  }

  const physical = factTable.columns.filter((c) => !c.deleted && !c.isVirtual);
  const sdkConnections = useSdkConnectionsByKey(
    physical.some((c) => c.column === SDK_KEY_COLUMN),
  );
  const sdkConnectionsFor = (col: ColumnInterface) =>
    col.column === SDK_KEY_COLUMN ? sdkConnections : undefined;

  // Shown even with no columns, since a failed detection is when it's needed
  const refreshButton = canEdit ? (
    <Button
      size="sm"
      variant="ghost"
      icon={<PiArrowClockwise />}
      loading={refreshing || !!factTable.columnRefreshPending}
      onClick={refreshColumns}
    >
      Refresh
    </Button>
  ) : null;
  const virtual = factTable.columns.filter((c) => !c.deleted && c.isVirtual);

  return (
    <>
      {editOpen?.isVirtual ? (
        <VirtualColumnModal
          close={() => setEditOpen(null)}
          factTable={factTable}
          existing={editOpen}
          canDelete={canManageVirtual}
        />
      ) : editOpen ? (
        <EditColumnModal
          close={() => setEditOpen(null)}
          factTable={factTable}
          column={editOpen}
        />
      ) : null}
      {newVirtualOpen && (
        <VirtualColumnModal
          close={() => setNewVirtualOpen(false)}
          factTable={factTable}
        />
      )}

      {factTable.columnsError && (
        <Callout status="error">
          <span>
            <strong>
              Error {physical.length > 0 ? "refreshing" : "detecting"} columns
            </strong>
            : {factTable.columnsError}
          </span>
        </Callout>
      )}
      {physical.length > 0 ? (
        <ColumnsTable
          factTable={factTable}
          columns={physical}
          toolbar={refreshButton}
          renderDetail={(col) => (
            <>
              {col.name && col.name !== col.column ? (
                <Text as="div" size="sm" color="text-mid">
                  {col.name}
                </Text>
              ) : null}
              {col.description ? (
                <Text as="div" size="sm" color="text-mid">
                  {col.description}
                </Text>
              ) : null}
            </>
          )}
          sdkConnectionsFor={sdkConnectionsFor}
          onEdit={canEdit ? setEditOpen : undefined}
          // JSON columns list their sub-fields. Only string columns get top
          // values, and never identifiers, which the server doesn't collect
          // values for.
          renderSummary={(col, matchingJsonFields) =>
            col.datatype === "json" ? (
              <JsonFieldsPanel
                // A new search filters again after Show all
                key={matchingJsonFields.join(" ")}
                factTable={factTable}
                column={col}
                matching={matchingJsonFields}
              />
            ) : getColumnRole(factTable, col.column) === "identifier" ? (
              <Text color="text-mid">
                No value summary for identifier columns.
              </Text>
            ) : col.disableTopValues ? (
              <Text color="text-mid">
                Top values are turned off for this column.
              </Text>
            ) : col.datatype === "string" ? (
              <ColumnValuesPanel
                datasourceId={factTable.datasource}
                column={col}
                counts={valueCounts.counts[col.column]}
                loading={!!valueCounts.loading[col.column]}
                error={valueCounts.errors[col.column]}
                onLoad={
                  canLoadCounts ? () => valueCounts.load(col.column) : undefined
                }
                sdkConnections={sdkConnectionsFor(col)}
              />
            ) : (
              <Text color="text-mid">
                No value summary for {col.datatype || "unknown"} columns.
              </Text>
            )
          }
        />
      ) : (
        <Callout status="warning" mt="3" action={refreshButton}>
          <span>
            <strong>Unable to auto-detect columns</strong>. Double check your
            SQL above to make sure it&apos;s correct and returning rows.
          </span>
        </Callout>
      )}

      <Flex justify="between" align="center" mt="5" mb="2">
        <Heading as="h3" size="md" mb="0">
          Virtual Columns
        </Heading>
        {canManageVirtual ? (
          <Button size="sm" onClick={() => setNewVirtualOpen(true)}>
            Add virtual column
          </Button>
        ) : null}
      </Flex>
      {virtual.length > 0 ? (
        <ColumnsTable
          factTable={factTable}
          columns={virtual}
          label="virtual columns"
          renderDetail={(col) => (
            <Text as="div" size="sm" color="text-mid">
              <span className={styles.mono}>{col.sql}</span>
            </Text>
          )}
          onEdit={canManageVirtual ? setEditOpen : undefined}
          renderSummary={(col) => (
            <>
              <Text
                as="div"
                size="sm"
                weight="semibold"
                color="text-mid"
                textTransform="uppercase"
                mb="2"
              >
                Expression
              </Text>
              <div className={styles.expression}>{col.sql}</div>
            </>
          )}
        />
      ) : (
        <Text color="text-mid">No virtual columns yet.</Text>
      )}
    </>
  );
}

function ColumnsTable({
  factTable,
  columns,
  toolbar,
  label = "columns",
  renderDetail,
  renderSummary,
  onEdit,
  sdkConnectionsFor,
}: {
  factTable: FactTableInterface;
  columns: ColumnInterface[];
  toolbar?: ReactNode;
  // What the rows are, for the search placeholder and empty state
  label?: string;
  renderDetail: (column: ColumnInterface) => ReactNode;
  // The expanded row's summary, given the JSON sub-fields the search names
  renderSummary: (
    column: ColumnInterface,
    matchingJsonFields: string[],
  ) => ReactNode;
  // Omitted when the viewer can't edit these columns
  onEdit?: (column: ColumnInterface) => void;
  // SDK Connections to name a column's values by, for columns that hold SDK keys
  sdkConnectionsFor?: (
    column: ColumnInterface,
  ) => Map<string, SDKConnectionInterface> | undefined;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);

  const computed = useAddComputedFields(columns, (column) => ({
    ...column,
    name: column.name || column.column,
    id: column.name || column.column,
    roleLabels: getColumnRoleLabels(factTable, column),
    // JSON sub-fields live in their column's panel, but search still finds them
    jsonFieldPaths: Object.keys(column.jsonFields || {})
      .map((field) => jsonFieldPath(column.column, field))
      .join(" "),
    type:
      column.datatype === "number"
        ? column.numberFormat || "number"
        : column.datatype,
  }));

  const { items, searchInputProps, SortableTableColumnHeader, pagination } =
    useSearch({
      items: computed,
      defaultSortField: "dateCreated",
      localStorageKey: "factColumns",
      searchFields: ["name^3", "description", "column^2", "jsonFieldPaths"],
      pageSize: 10,
      // Several tables on this page search, so none of them owns ?q=
      disableUrlSearchTerm: true,
    });

  return (
    <>
      {computed.some((col) => col.datatype === "") && (
        <Callout status="warning" mt="2">
          <span>
            Could not detect the data type for some columns. You can manually
            specify data types below. Only numeric columns can be used to create
            Fact Metrics.
          </span>
        </Callout>
      )}
      <Flex direction="column" gap="3" mt="2">
        <Flex justify="between" align="center" gap="3">
          <TextField
            size="sm"
            type="search"
            placeholder={`Search ${columns.length} ${label}`}
            {...searchInputProps}
          />
          {toolbar}
        </Flex>
        <Table variant="list" roundedCorners>
          <TableHeader>
            <TableRow>
              <TableColumnHeader style={{ width: 32 }} />
              <SortableTableColumnHeader field="column">
                Column
              </SortableTableColumnHeader>
              <SortableTableColumnHeader field="type">
                Type
              </SortableTableColumnHeader>
              <TableColumnHeader>Roles</TableColumnHeader>
              <TableColumnHeader>Values</TableColumnHeader>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((col) => {
              const matchingJsonFields = getMatchingJsonFields(
                col,
                searchInputProps.value,
              );
              const isOpen = expanded === col.column;
              const toggle = () => setExpanded(isOpen ? null : col.column);
              return (
                <Fragment key={col.column}>
                  <TableRow
                    align="center"
                    className={isOpen ? styles.openRow : undefined}
                    onClick={toggle}
                    style={{ cursor: "pointer" }}
                  >
                    <TableCell className={styles.iconCell}>
                      <IconButton
                        variant="ghost"
                        size="1"
                        aria-expanded={isOpen}
                        aria-label={`${isOpen ? "Collapse" : "Expand"} ${col.column}`}
                      >
                        <PiCaretRightBold
                          style={{
                            transform: isOpen ? "rotate(90deg)" : undefined,
                          }}
                        />
                      </IconButton>
                    </TableCell>
                    <TableCell>
                      <span className={`${styles.mono} ${styles.name}`}>
                        {col.column}
                      </span>
                      {renderDetail(col)}
                      {matchingJsonFields.length > 0 ? (
                        <Text as="div" size="sm" color="text-mid">
                          Matching fields:{" "}
                          <span className={styles.mono}>
                            {matchingJsonFields.join(", ")}
                          </span>
                        </Text>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      {col.datatype || "unknown"}{" "}
                      {col.datatype === "number" && col.numberFormat && (
                        <>({col.numberFormat})</>
                      )}
                      {col.datatype === "" && (
                        <Tooltip content="Unable to detect the data type. Edit this column to set one.">
                          <span style={{ display: "inline-flex" }}>
                            <PiWarningFill color="var(--amber-11)" />
                          </span>
                        </Tooltip>
                      )}
                    </TableCell>
                    <TableCell>
                      <Flex gap="1" wrap="wrap">
                        {[
                          ...col.roleLabels,
                          col.alwaysInlineFilter && "Filter",
                          col.isAutoSliceColumn && "Auto Slice",
                        ]
                          .filter((role): role is string => !!role)
                          .map((role) => (
                            <Badge
                              key={role}
                              label={role}
                              color="violet"
                              variant="soft"
                            />
                          ))}
                      </Flex>
                    </TableCell>
                    <TableCell>
                      <ColumnValues
                        values={col.topValues}
                        sdkConnections={sdkConnectionsFor?.(col)}
                      />
                    </TableCell>
                  </TableRow>
                  {isOpen ? (
                    // Starts under the name so it reads as part of the row
                    <TableRow data-no-hover>
                      <TableCell />
                      <TableCell colSpan={4}>
                        <Flex justify="between" align="start" gap="3" py="2">
                          <Box flexGrow="1">
                            {renderSummary(col, matchingJsonFields)}
                          </Box>
                          {onEdit ? (
                            <Box flexShrink="0">
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => onEdit(col)}
                              >
                                Edit column
                              </Button>
                            </Box>
                          ) : null}
                        </Flex>
                      </TableCell>
                    </TableRow>
                  ) : null}
                </Fragment>
              );
            })}
            {!items.length ? (
              <TableRow>
                <TableCell colSpan={5}>
                  <Text color="text-mid">No {label} match your search.</Text>
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </Flex>
      {pagination}
    </>
  );
}

// A JSON column's detected sub-fields, or only those the search names
function JsonFieldsPanel({
  factTable,
  column,
  matching,
}: {
  factTable: FactTableInterface;
  column: ColumnInterface;
  matching: string[];
}) {
  const [showAll, setShowAll] = useState(false);
  const allFields = Object.entries(column.jsonFields || {});
  // Only when the search hides some fields
  const filtered =
    !showAll && matching.length > 0 && matching.length < allFields.length;
  const fields = filtered
    ? allFields.filter(([field]) => matching.includes(field))
    : allFields;
  const topValuesOff = !!column.disableTopValues;
  if (!fields.length) {
    return (
      <Text color="text-mid">No fields detected in this JSON column.</Text>
    );
  }
  return (
    <>
      {topValuesOff ? (
        <Text as="div" size="sm" color="text-mid" mb="2">
          Top values are turned off for this column.
        </Text>
      ) : null}
      {filtered ? (
        <Text as="div" size="sm" color="text-mid" mb="2">
          Showing {fields.length} of {pluralize(allFields.length, "field")},
          filtered by your search.{" "}
          <Link onClick={() => setShowAll(true)}>Show all</Link>
        </Text>
      ) : null}
      <Table variant="list" roundedCorners>
        <TableHeader>
          <TableRow>
            <TableColumnHeader>Field</TableColumnHeader>
            <TableColumnHeader>Type</TableColumnHeader>
            {topValuesOff ? null : (
              <TableColumnHeader>Values</TableColumnHeader>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {fields.map(([field, data]) => {
            const path = jsonFieldPath(column.column, field);
            // An identifier or timestamp can be mapped to a sub-field
            const role = getColumnRole(factTable, path);
            return (
              <TableRow key={field}>
                <TableCell>
                  <Flex align="center" gap="2" wrap="wrap">
                    <span className={styles.mono}>{path}</span>
                    {role ? (
                      <Badge
                        label={ROLE_LABELS[role]}
                        color="violet"
                        variant="soft"
                      />
                    ) : null}
                  </Flex>
                </TableCell>
                <TableCell>{data.datatype || "unknown"}</TableCell>
                {topValuesOff ? null : (
                  <TableCell>
                    <ColumnValues values={data.topValues} />
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </>
  );
}
