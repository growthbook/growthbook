import { useMemo, useRef, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import uniqId from "uniqid";
import omit from "lodash/omit";
import {
  findFeatureUsageColumnsNeedingQuotes,
  getColumnsNeedingQuotesMessage,
  getFeatureUsageAttributesColumn,
  getFeatureUsageEnvironmentColumn,
  getFeatureUsageFeatureKeyColumn,
  getFeatureUsageIdentifierColumn,
  getFeatureUsageIdentifierJsonField,
  getFeatureUsageJsonFieldError,
  getFeatureUsageRuleIdColumn,
  getFeatureUsageSourceColumn,
  getFeatureUsageTimestampColumn,
  getFeatureUsageValueColumn,
  getFeatureUsageVariationIdColumn,
  FEATURE_USAGE_JSON_ROOT_TYPES,
  isStandardFeatureUsageTable,
  splitFeatureUsageJsonField,
} from "shared/util";
import {
  DataSourceInterfaceWithParams,
  FeatureUsageQuery,
  FeatureUsageQueryColumnMapping,
} from "shared/types/datasource";
import { DetectedColumn } from "shared/types/fact-table";
import { getDataSourceSqlDialect } from "shared/dialects";
import SourceStep from "@/components/SchemaBrowser/SourceStep";
import {
  SQL_BODY_HEIGHT,
  useSourceTable,
} from "@/components/SchemaBrowser/useSourceTable";
import ColumnMappingRow, {
  validColumn,
} from "@/components/SchemaBrowser/ColumnMappingRow";
import ColumnMappingSection from "@/components/SchemaBrowser/ColumnMappingSection";
import PartitionMappingRow from "@/components/SchemaBrowser/PartitionMappingRow";
import SourceSummary from "@/components/SchemaBrowser/SourceSummary";
import {
  findColumnByName,
  getDefaultTimestampColumn,
  getRemappedUserIdColumns,
  isIdentifierCandidate,
  isTimestampCandidate,
  rematchColumn,
  rematchUserIdColumns,
  SourceTableTemplate,
} from "@/services/factTables";
import { useAttributeSchema } from "@/services/features";
import ModalPaged from "@/ui/Modal/Patterns/ModalPaged";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { DocLink } from "@/components/DocLink";
import Callout from "@/ui/Callout";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import { IDENTIFIER_TYPES_ANCHOR_ID } from "@/components/Settings/EditDataSource/anchorIds";
import { DataSourceEnvironmentsLine } from "@/components/Settings/EditDataSource/DataSourceEnvironments";

// Text columns with these names usually hold the SDK's attributes as JSON
const ATTRIBUTE_COLUMN_NAMES = [
  "attributes",
  "user_attributes",
  "attr",
  "attrs",
  "context",
  "context_json",
  "properties",
  "properties_json",
];

const canHoldJson = (c: DetectedColumn) =>
  FEATURE_USAGE_JSON_ROOT_TYPES.includes(c.datatype);

const isJsonRoot = (c: DetectedColumn, root: string) =>
  c.column === root && canHoldJson(c);

// GrowthBook's standard table is recognized from its column names instead
const NO_TEMPLATES: SourceTableTemplate[] = [];

const DEFAULT_QUERY = `SELECT\n  timestamp,\n  feature_key,\n  environment,\n  value\nFROM feature_usage`;

// Names a feature key column is matched on, best first
const FEATURE_KEY_NAMES = [
  "feature_key",
  "feature",
  "flag",
  "flag_key",
  "feature_id",
  "feature_name",
  "flag_name",
];

// Standard columns other than the timestamp, feature key and identifiers, with
// the names a column is matched on (best first) and what each holds. Matching
// ignores case and non-letters, so `ruleId` matches `rule_id`.
const OPTIONAL_ROLES = [
  {
    key: "environment",
    kind: "environment",
    label: "Environment",
    names: ["environment", "env"],
    tooltip: "In which environment the Feature Flag was evaluated.",
    getColumn: getFeatureUsageEnvironmentColumn,
  },
  {
    key: "value",
    kind: "value",
    label: "Value",
    names: ["value", "feature_value", "served_value", "val", "feature_val"],
    tooltip: "The value that was served for the Feature Flag.",
    getColumn: getFeatureUsageValueColumn,
  },
  {
    key: "attributes",
    kind: "attributes",
    label: "Attributes",
    names: [
      "attributes",
      "context_json",
      "context",
      "user_attributes",
      "attr",
      "attrs",
    ],
    tooltip: "The user attributes used for this evaluation, as JSON.",
    getColumn: getFeatureUsageAttributesColumn,
  },
  {
    key: "rule_id",
    kind: "rule",
    label: "Rule ID",
    names: ["rule_id", "rule"],
    tooltip:
      "The rule ID from the Feature Flag that ultimately provided the value.",
    getColumn: getFeatureUsageRuleIdColumn,
  },
  {
    key: "variation_id",
    kind: "variation",
    label: "Variation ID",
    names: ["variation_id", "variation", "var_id"],
    tooltip: "The experiment variation ID that provided the value.",
    getColumn: getFeatureUsageVariationIdColumn,
  },
  {
    key: "source",
    kind: "source",
    label: "Value source",
    names: ["source"],
    tooltip:
      "The type of rule or configuration that provided the value, like rule, experiment, default, etc.",
    getColumn: getFeatureUsageSourceColumn,
  },
] as const;

type OptionalRole = (typeof OPTIONAL_ROLES)[number]["key"];

const MAPPING_KEYS: Record<
  OptionalRole,
  keyof Omit<FeatureUsageQueryColumnMapping, "userIdColumns">
> = {
  environment: "environmentColumn",
  value: "valueColumn",
  attributes: "attributesColumn",
  rule_id: "ruleIdColumn",
  variation_id: "variationIdColumn",
  source: "sourceColumn",
};

function getFeatureUsageColumnMappingError(
  columns: DetectedColumn[],
  fromTable?: boolean,
): string | null {
  if (!columns.some(isTimestampCandidate)) {
    return fromTable
      ? "Selected table does not have a timestamp column."
      : "Your query must return a date column to use as the timestamp.";
  }
  if (!columns.some(isIdentifierCandidate)) {
    return fromTable
      ? "Selected table does not have a column for the feature key."
      : "Your query must return a string column to use as the feature key.";
  }
  if (columns.length < 2) {
    return fromTable
      ? "Selected table must have separate timestamp and feature key columns."
      : "Your query must return separate timestamp and feature key columns.";
  }
  return null;
}

// Attributes are read as JSON, so only columns that can hold it are offered,
// plus the saved column so a refresh that re-types it doesn't drop the mapping
const getRoleOptions = (
  key: OptionalRole,
  columns: DetectedColumn[],
  savedColumn?: string,
) =>
  key === "attributes"
    ? columns.filter((c) => canHoldJson(c) || c.column === savedColumn)
    : columns;

function findDuplicateColumn(columns: unknown[]) {
  const mapped = columns.filter(
    (c): c is string => typeof c === "string" && !!c,
  );
  return mapped.find((c, i) => mapped.indexOf(c) !== i);
}

// The column each standard column reads from
function getSavedRoleColumns(query: FeatureUsageQuery): Record<string, string> {
  const mapping = query.columnMapping ?? {};
  return {
    timestamp: getFeatureUsageTimestampColumn(query),
    feature_key: getFeatureUsageFeatureKeyColumn(query),
    // An optional column is used when it's mapped, or when the query returns
    // its standard name
    ...Object.fromEntries(
      OPTIONAL_ROLES.filter(
        ({ key }) =>
          !!mapping[MAPPING_KEYS[key]] ||
          !!query.columns?.some((c) => c.column === key),
      ).map(({ key, getColumn }) => [key, getColumn(query)]),
    ),
  };
}

// The column each identifier type reads from. Kept apart from the standard
// columns, since an identifier type can share a standard column's name.
function getSavedIdColumns(query: FeatureUsageQuery): Record<string, string> {
  return Object.fromEntries(
    (query.userIdTypes ?? []).map((type) => [
      type,
      getFeatureUsageIdentifierColumn(query, type),
    ]),
  );
}

// Queries saved before detected columns were stored only tell us the columns
// they use, and not their types, until the columns are refreshed.
function getSavedColumns(query: FeatureUsageQuery): DetectedColumn[] {
  if (query.columns?.length) return query.columns;
  const timestamp = getFeatureUsageTimestampColumn(query);
  const mapping = query.columnMapping ?? {};
  const known = new Set([
    timestamp,
    getFeatureUsageFeatureKeyColumn(query),
    ...OPTIONAL_ROLES.filter(({ key }) => !!mapping[MAPPING_KEYS[key]]).map(
      ({ getColumn }) => getColumn(query),
    ),
    ...(query.userIdTypes ?? []).map(
      (type) =>
        getFeatureUsageIdentifierJsonField(query, type)?.root ??
        getFeatureUsageIdentifierColumn(query, type),
    ),
  ]);
  return [...known].map((column) => ({
    column,
    datatype: column === timestamp ? "date" : "",
  }));
}

// A dotted value is a JSON field, unless it's the type's own name: an Event
// Forwarder can name a type after an attribute like "user.id"
const isJsonField = (type: string, column: string) =>
  column !== type && column.includes(".");

export const FeatureEvaluationQueryModal = ({
  featureUsageQuery,
  dataSource,
  onSave,
  onCancel,
}: {
  featureUsageQuery?: FeatureUsageQuery;
  dataSource: DataSourceInterfaceWithParams;
  onSave: (featureUsageQuery: FeatureUsageQuery) => Promise<void>;
  onCancel: () => void;
}) => {
  const permissionsUtil = usePermissionsUtil();
  const attributes = useAttributeSchema(false);

  const savedRoleColumns = featureUsageQuery
    ? getSavedRoleColumns(featureUsageQuery)
    : {};
  const savedIdColumns = featureUsageQuery
    ? getSavedIdColumns(featureUsageQuery)
    : {};
  const savedUserIdTypes = featureUsageQuery?.userIdTypes ?? [];

  // Editing starts on the mapping, since most edits don't touch the SQL.
  const [page, setPage] = useState(featureUsageQuery ? "configure" : "sql");
  const [sql, setSql] = useState(
    () => featureUsageQuery?.query ?? DEFAULT_QUERY,
  );
  const [savedColumns] = useState(() =>
    featureUsageQuery ? getSavedColumns(featureUsageQuery) : null,
  );

  const [timestampColumn, setTimestampColumn] = useState(
    savedRoleColumns.timestamp ?? "",
  );
  const [featureKeyColumn, setFeatureKeyColumn] = useState(
    savedRoleColumns.feature_key ?? "",
  );
  const [optionalColumns, setOptionalColumns] = useState<
    Partial<Record<OptionalRole, string>>
  >(() =>
    Object.fromEntries(
      OPTIONAL_ROLES.filter(({ key }) => savedRoleColumns[key]).map(
        ({ key }) => [key, savedRoleColumns[key]],
      ),
    ),
  );
  const [userIdColumns, setUserIdColumns] = useState<Record<string, string>>(
    () =>
      Object.fromEntries(
        savedUserIdTypes.map((idType) => [idType, savedIdColumns[idType]]),
      ),
  );
  const validateSql = useRef<(() => Promise<void>) | null>(null);

  const identifierTypes = useMemo(
    () => (dataSource.settings.userIdTypes || []).map((t) => t.userIdType),
    [dataSource],
  );
  const canRunQueries = permissionsUtil.canRunTestQueries(dataSource);

  const remapColumns = (cols: DetectedColumn[]) => {
    setTimestampColumn((prev) =>
      rematchColumn(prev, cols, () => getDefaultTimestampColumn(cols)),
    );
    setFeatureKeyColumn((prev) =>
      rematchColumn(
        prev,
        cols,
        () =>
          FEATURE_KEY_NAMES.map((n) => findColumnByName(cols, n)).find(
            Boolean,
          ) ?? "",
      ),
    );
    setOptionalColumns((prev) =>
      Object.fromEntries(
        OPTIONAL_ROLES.map(({ key, names }) => [
          key,
          rematchColumn(
            prev[key] ?? "",
            cols,
            () =>
              names
                .map((n) => findColumnByName(getRoleOptions(key, cols), n))
                .find(Boolean) ?? "",
          ),
        ]).filter(([, column]) => column),
      ),
    );
    setUserIdColumns((prev) => {
      const rematched = rematchUserIdColumns(prev, identifierTypes, cols);
      // rematchUserIdColumns only keeps fields of JSON-typed columns; a field
      // of a text column holding JSON survives too
      const keptFields = Object.fromEntries(
        Object.entries(prev).filter(([type, column]) => {
          if (!isJsonField(type, column)) return false;
          const parts = splitFeatureUsageJsonField(column);
          return parts && cols.some((c) => isJsonRoot(c, parts.root));
        }),
      );
      return { ...rematched, ...keptFields };
    });
  };

  const source = useSourceTable({
    datasource: dataSource,
    // A saved query keeps only its SQL, so edits stay in SQL mode
    tableModeAvailable: !featureUsageQuery,
    templates: NO_TEMPLATES,
    queryType: "featureUsageQueryTest",
    sql,
    setSql,
    initialColumns: savedColumns,
    getColumnMappingError: getFeatureUsageColumnMappingError,
    onSelectTable: () => {
      // Otherwise the previous table's mappings carry over
      setTimestampColumn("");
      setFeatureKeyColumn("");
      setOptionalColumns({});
      setUserIdColumns({});
    },
    onColumnsChanged: remapColumns,
  });
  const { mode, selectedTable, partition, detected, querySql } = source;
  // False while editing a query saved before its columns were stored, whose
  // columns are only guessed from its mapping
  const columnsDetected =
    !featureUsageQuery ||
    !!featureUsageQuery.columns?.length ||
    detected !== savedColumns;

  const columns: DetectedColumn[] = detected || [];
  const timestampOptions = columns.filter(
    (c) => isTimestampCandidate(c) || c.column === savedRoleColumns.timestamp,
  );
  const stringOptions = columns.filter(isIdentifierCandidate);
  // Like the timestamp, the saved feature key stays an option after a refresh
  const featureKeyOptions = columns.filter(
    (c) =>
      isIdentifierCandidate(c) || c.column === savedRoleColumns.feature_key,
  );
  // Columns a typed JSON field can be read from
  const jsonRootNames = columns.filter(canHoldJson).map((c) => c.column);
  // Identifiers can also be a field inside a JSON column; the org's attributes
  // are the fields the SDK sends. They're suggested for JSON columns and for
  // text columns named like they hold attributes.
  const suggestedRoots = columns
    .filter(
      (c) =>
        c.datatype === "json" ||
        (canHoldJson(c) &&
          ATTRIBUTE_COLUMN_NAMES.includes(c.column.toLowerCase())),
    )
    .map((c) => c.column);
  const identifierOptions: DetectedColumn[] = [
    ...stringOptions,
    ...suggestedRoots.flatMap((root) =>
      attributes
        .map((a) => `${root}.${a.property}`)
        // Attribute names that can't be read as a JSON field aren't offered
        .filter(
          (path) =>
            !getFeatureUsageJsonFieldError({
              columnMapping: { userIdColumns: { id: path } },
              columns,
            }),
        )
        .map((path) => ({ column: path, datatype: "string" as const })),
    ),
  ];

  const isValidIdentifier = (value: string) =>
    !!value &&
    (!!validColumn(identifierOptions, value) ||
      (!!splitFeatureUsageJsonField(value) &&
        jsonRootNames.includes(value.split(".")[0])));
  // A value that can't be used is flagged on its row rather than dropped on save
  const identifierErrors: Record<string, string | null> = Object.fromEntries(
    identifierTypes.map((t) => {
      const value = userIdColumns[t] || "";
      if (!value) return [t, null];
      // JSON fields are checked even when suggested
      if (isJsonField(t, value)) {
        return [
          t,
          getFeatureUsageJsonFieldError({
            columnMapping: { userIdColumns: { [t]: value } },
            columns,
          }),
        ];
      }
      if (validColumn(identifierOptions, value)) return [t, null];
      if (value === savedIdColumns[t]) {
        return [t, `Your query no longer returns "${value}". Select a column.`];
      }
      return [
        t,
        jsonRootNames.length
          ? suggestedRoots.length
            ? `Enter a JSON field like "${suggestedRoots[0]}.${t}", or select a column.`
            : "Enter a JSON field (column.field), or select a column."
          : `Your query doesn't return "${value}". Select a column.`,
      ];
    }),
  );
  const identifierError = Object.values(identifierErrors).find(Boolean);
  const mappedUserIdTypes = identifierTypes.filter(
    (t) => isValidIdentifier(userIdColumns[t] || "") && !identifierErrors[t],
  );

  // On the first step the link closes the modal and scrolls to the section.
  // Later steps open the page in a new tab, so the mapping isn't lost.
  const getIdentifierTypesCallout = (closeToLink: boolean) =>
    identifierTypes.length ? null : (
      <Callout
        status="warning"
        size="sm"
        action={
          closeToLink ? (
            <Link
              href={`#${IDENTIFIER_TYPES_ANCHOR_ID}`}
              onClick={(e) => {
                // The section is on this page; a hash change would be read as
                // a tab id
                e.preventDefault();
                onCancel();
                document
                  .getElementById(IDENTIFIER_TYPES_ANCHOR_ID)
                  ?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
            >
              Add identifier types
            </Link>
          ) : (
            <Link
              href={`/datasources/${dataSource.id}#${IDENTIFIER_TYPES_ANCHOR_ID}`}
              external
            >
              Add identifier types
            </Link>
          )
        }
      >
        This Data Source has no identifier types yet, so user IDs won&apos;t be
        mapped.
      </Callout>
    );

  const environmentsLine = (
    <DataSourceEnvironmentsLine
      datasource={dataSource}
      canEdit={permissionsUtil.canUpdateDataSourceSettings(dataSource)}
    />
  );

  const mappingForChecks: FeatureUsageQueryColumnMapping = {
    timestampColumn,
    featureKeyColumn,
    ...Object.fromEntries(
      OPTIONAL_ROLES.map(({ key }) => [
        MAPPING_KEYS[key],
        optionalColumns[key] || undefined,
      ]),
    ),
    userIdColumns: Object.fromEntries(
      mappedUserIdTypes.map((t) => [t, userIdColumns[t]]),
    ),
  };
  const columnsNeedingQuotes = findFeatureUsageColumnsNeedingQuotes(
    { columnMapping: mappingForChecks },
    getDataSourceSqlDialect(dataSource.type)?.unquotedIdentifierFold,
  );

  // A new query on GrowthBook's standard table has nothing left to map, as
  // long as every identifier type found its column and the automatic mapping
  // would save as it is
  const isStandardTable =
    !featureUsageQuery &&
    mode === "table" &&
    !!selectedTable &&
    !!detected &&
    isStandardFeatureUsageTable({
      timestamp: timestampColumn,
      feature_key: featureKeyColumn,
      ...optionalColumns,
    }) &&
    // A loose match, like userId for user_id, still needs the user to confirm
    identifierTypes.every(
      (t) => mappedUserIdTypes.includes(t) && userIdColumns[t] === t,
    ) &&
    !columnsNeedingQuotes.length &&
    !findDuplicateColumn([
      timestampColumn,
      featureKeyColumn,
      ...Object.values(optionalColumns),
      ...mappedUserIdTypes.map((t) => userIdColumns[t]),
    ]);

  const missingColumns = featureUsageQuery
    ? [
        { role: "Timestamp", column: timestampColumn },
        { role: "Feature key", column: featureKeyColumn },
        ...OPTIONAL_ROLES.map(({ key, label }) => ({
          role: label,
          column: optionalColumns[key] || "",
        })),
        // Only saved identifier columns; a typed value is checked on its row,
        // and JSON fields aren't result columns
        ...identifierTypes.map((t) => {
          const column = userIdColumns[t] || "";
          return {
            role: t,
            column:
              column === savedIdColumns[t] && !isJsonField(t, column)
                ? column
                : "",
          };
        }),
      ].filter(
        ({ column }) => column && !columns.some((c) => c.column === column),
      )
    : [];

  async function submit() {
    if (!detected) throw new Error("Test your SQL first");

    const timestamp = validColumn(timestampOptions, timestampColumn);
    const featureKey = validColumn(featureKeyOptions, featureKeyColumn);
    if (!timestamp) throw new Error("Select a timestamp column");
    if (!featureKey) throw new Error("Select a feature key column");

    const optional = Object.fromEntries(
      OPTIONAL_ROLES.map(({ key }) => [
        key,
        validColumn(
          getRoleOptions(key, columns, savedRoleColumns[key]),
          optionalColumns[key] || "",
        ),
      ]).filter(([, column]) => column),
    );

    // The generated SQL can't tell columns apart when they share one
    const mapped = [
      timestamp,
      featureKey,
      ...Object.values(optional),
      ...mappedUserIdTypes.map((t) => userIdColumns[t]),
    ];
    const duplicate = findDuplicateColumn(mapped);
    if (duplicate) {
      throw new Error(
        `Column "${duplicate}" is mapped more than once. Map each column to one role.`,
      );
    }
    if (columnsNeedingQuotes.length) {
      throw new Error(getColumnsNeedingQuotesMessage(columnsNeedingQuotes));
    }
    if (identifierError) throw new Error(identifierError);

    const remappedUserIds = getRemappedUserIdColumns(
      mappedUserIdTypes,
      userIdColumns,
    );

    // Only columns whose name isn't the standard one are stored
    const columnMapping: FeatureUsageQueryColumnMapping = Object.fromEntries(
      Object.entries({
        timestampColumn: timestamp !== "timestamp" ? timestamp : undefined,
        featureKeyColumn: featureKey !== "feature_key" ? featureKey : undefined,
        ...Object.fromEntries(
          OPTIONAL_ROLES.map(({ key }) => [
            MAPPING_KEYS[key],
            optional[key] && optional[key] !== key ? optional[key] : undefined,
          ]),
        ),
        userIdColumns: Object.keys(remappedUserIds).length
          ? remappedUserIds
          : undefined,
      }).filter(([, value]) => value !== undefined),
    );

    const saved: FeatureUsageQuery = {
      // Keep fields this modal doesn't edit, but not a stale mapping.
      ...omit(featureUsageQuery ?? {}, ["columnMapping"]),
      id: featureUsageQuery?.id ?? uniqId("fuq_"),
      query: querySql,
      userIdTypes: mappedUserIdTypes,
      ...(columnsDetected
        ? {
            columns: columns.map(({ column, datatype, warehouseType }) => ({
              column,
              datatype,
              ...(warehouseType ? { warehouseType } : {}),
            })),
          }
        : {}),
      ...(Object.keys(columnMapping).length ? { columnMapping } : {}),
    };

    await onSave(saved);
  }

  return (
    <ModalPaged
      open={true}
      trackingEventModalType={
        featureUsageQuery
          ? "edit-feature-usage-query"
          : "new-feature-usage-query"
      }
      header={
        featureUsageQuery
          ? "Edit Feature Usage Query"
          : "Add Feature Usage Query"
      }
      page={page}
      setPage={setPage}
      submit={submit}
      close={onCancel}
      cta={featureUsageQuery ? "Save" : "Add"}
      size="lg"
      showSteps={false}
      onBack={source.backToTableMode}
      pages={[
        {
          id: "sql",
          label: "Write SQL",
          size: mode === "sql" ? "max" : undefined,
          blocked: source.continueBlocked,
          onNext: () => validateSql.current?.(),
          content: (
            <Box
              style={mode === "sql" ? { height: SQL_BODY_HEIGHT } : undefined}
            >
              <SourceStep
                key={mode}
                source={source}
                validateRef={validateSql}
                placeholder={DEFAULT_QUERY}
                tableHint={
                  <>
                    {isStandardTable ? (
                      <Callout status="info" size="sm">
                        GrowthBook standard feature usage table detected. Its
                        columns are mapped for you.
                      </Callout>
                    ) : (
                      <Text size="sm" color="text-mid">
                        Setting up a new table? Create it with GrowthBook&apos;s
                        standard columns and you can skip the mapping.{" "}
                        <DocLink docSection="featureUsageStandardTable">
                          View the standard table
                        </DocLink>
                      </Text>
                    )}
                    {getIdentifierTypesCallout(true)}
                    {environmentsLine}
                  </>
                }
              />
            </Box>
          ),
        },
        {
          id: "configure",
          label: "Configure",
          hidden: isStandardTable,
          content: (
            <Flex direction="column" gap="3">
              <SourceSummary
                table={mode === "table" ? (selectedTable?.path ?? null) : null}
                sql={querySql}
                onEdit={() => setPage("sql")}
              />

              {getIdentifierTypesCallout(false)}
              {environmentsLine}

              <ColumnMappingSection
                source={source}
                canRefresh={!!featureUsageQuery}
                canRunQueries={canRunQueries}
                columnsDetected={columnsDetected}
                missingColumns={missingColumns}
                messages={
                  columnsNeedingQuotes.length ? (
                    <Callout status="warning" size="sm" mb="2">
                      {getColumnsNeedingQuotesMessage(columnsNeedingQuotes)}
                    </Callout>
                  ) : null
                }
              >
                <ColumnMappingRow
                  label="Timestamp"
                  kind="timestamp"
                  tooltip="When the Feature Flag was evaluated."
                  markRequired
                  value={timestampColumn}
                  options={timestampOptions}
                  setValue={setTimestampColumn}
                />
                <ColumnMappingRow
                  label="Feature key"
                  kind="feature"
                  tooltip="Which Feature Flag was evaluated."
                  markRequired
                  value={featureKeyColumn}
                  options={featureKeyOptions}
                  setValue={setFeatureKeyColumn}
                />
                {OPTIONAL_ROLES.slice(0, 3).map(
                  ({ key, kind, label, tooltip }) => (
                    <ColumnMappingRow
                      key={key}
                      label={label}
                      kind={kind}
                      tooltip={tooltip}
                      value={optionalColumns[key] || ""}
                      options={getRoleOptions(
                        key,
                        columns,
                        savedRoleColumns[key],
                      )}
                      setValue={(v) =>
                        setOptionalColumns((prev) => ({ ...prev, [key]: v }))
                      }
                      onRemove={() =>
                        setOptionalColumns((prev) => omit(prev, key))
                      }
                    />
                  ),
                )}
                {identifierTypes.map((idType) => (
                  <ColumnMappingRow
                    key={idType}
                    label={idType}
                    kind="identifier"
                    tooltip="A user-specific or custom identifier."
                    value={userIdColumns[idType] || ""}
                    options={identifierOptions}
                    setValue={(v) =>
                      setUserIdColumns((prev) => ({ ...prev, [idType]: v }))
                    }
                    onRemove={() =>
                      setUserIdColumns((prev) => omit(prev, idType))
                    }
                    error={identifierErrors[idType]}
                    customValue={
                      jsonRootNames.length
                        ? {
                            label: "Other JSON field...",
                            placeholder: suggestedRoots.length
                              ? `${suggestedRoots[0]}.field_name`
                              : "column.field",
                          }
                        : undefined
                    }
                  />
                ))}
                {OPTIONAL_ROLES.slice(3).map(
                  ({ key, kind, label, tooltip }) => (
                    <ColumnMappingRow
                      key={key}
                      label={label}
                      kind={kind}
                      tooltip={tooltip}
                      value={optionalColumns[key] || ""}
                      options={getRoleOptions(
                        key,
                        columns,
                        savedRoleColumns[key],
                      )}
                      setValue={(v) =>
                        setOptionalColumns((prev) => ({ ...prev, [key]: v }))
                      }
                      onRemove={() =>
                        setOptionalColumns((prev) => omit(prev, key))
                      }
                    />
                  ),
                )}
                {mode === "table" ? (
                  <PartitionMappingRow
                    partition={partition}
                    tooltip="Only reads recent partitions, to limit data scanned"
                  />
                ) : null}
              </ColumnMappingSection>
              {identifierTypes.length ? (
                <Text size="sm" color="text-mid">
                  If apps send an ID in different attributes, combine them in
                  the SQL, for example with COALESCE.
                </Text>
              ) : null}
            </Flex>
          ),
        },
      ]}
    />
  );
};
