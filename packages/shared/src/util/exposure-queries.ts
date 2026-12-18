import isEqual from "lodash/isEqual";
import omit from "lodash/omit";
import {
  DataSourceInterface,
  DataSourceSettings,
  ExposureQuery,
  ExposureQueryColumnMapping,
} from "shared/types/datasource";
import { ResolvedExposureQuery } from "shared/types/integrations";
import type { UnquotedIdentifierFold } from "shared/types/sql";
import type {
  ApiAssignmentQueryRef,
  ApiAssignmentQueryRefInput,
  AssignmentQueryField,
} from "../validators/assignment-query-field";
import {
  getManagedWarehouseAttributeIdentifierMap,
  isManagedWarehouse,
} from "./managedWarehouse";
import { isResourceAvailableTo } from "./projects";
import { isProjectListValidForProject } from ".";

type ExposureQueryIdentity = Pick<
  ExposureQuery,
  "id" | "userIdType" | "userIdTypes"
>;

// An experiment saved before it stored an assignment query id runs on the
// default query for its user id type
export type ExperimentAssignment = {
  exposureQueryId?: string;
  userIdType?: "anonymous" | "user";
};
export function getExperimentExposureQueryId(
  experiment: ExperimentAssignment,
): string {
  return (
    experiment.exposureQueryId ||
    (experiment.userIdType === "user" ? "user_id" : "anonymous_id")
  );
}

export function getPastExperimentQueryName(exposureQueryId: string): string {
  return `experiments_${exposureQueryId}`;
}

/** Falls back to `userIdType` for queries saved before `userIdTypes`. */
export function getExposureQueryIdentifierTypes(
  query: Pick<ExposureQuery, "userIdType" | "userIdTypes">,
): string[] {
  return query.userIdTypes?.length
    ? query.userIdTypes
    : [query.userIdType].filter(Boolean);
}

/** Null when the experiment's assignment query isn't on the Data Source. */
export function findExperimentExposureQuery(
  datasource: Pick<DataSourceInterface, "settings"> | null,
  experiment: ExperimentAssignment,
): ExposureQuery | null {
  const id = getExperimentExposureQueryId(experiment);
  return (
    datasource?.settings?.queries?.exposure?.find((q) => q.id === id) ?? null
  );
}

type WithColumnMapping = { columnMapping?: ExposureQueryColumnMapping };

// An unset mapping falls back to the canonical name, so SQL that aliases its
// columns to those names needs no mapping.
export function getExposureQueryExperimentIdColumn(
  query: WithColumnMapping,
): string {
  return query.columnMapping?.experimentIdColumn || "experiment_id";
}

export function getExposureQueryVariationIdColumn(
  query: WithColumnMapping,
): string {
  return query.columnMapping?.variationIdColumn || "variation_id";
}

export function getExposureQueryTimestampColumn(
  query: WithColumnMapping,
): string {
  return query.columnMapping?.timestampColumn || "timestamp";
}

export function getExposureQueryExperimentNameColumn(
  query: WithColumnMapping,
): string {
  return query.columnMapping?.experimentNameColumn || "experiment_name";
}

export function getExposureQueryVariationNameColumn(
  query: WithColumnMapping,
): string {
  return query.columnMapping?.variationNameColumn || "variation_name";
}

export function getExposureQueryIdentifierColumn(
  query: WithColumnMapping,
  identifierType: string,
): string {
  return query.columnMapping?.userIdColumns?.[identifierType] || identifierType;
}

const PLAIN_COLUMN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function getColumnsNeedingQuotesMessage(columns: string[]): string {
  const one = columns.length === 1;
  const names = columns.map((c) => `"${c}"`);
  const list = one
    ? names[0]
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const capitals = columns.some((c) => PLAIN_COLUMN_NAME.test(c));
  const special = columns.some((c) => !PLAIN_COLUMN_NAME.test(c));
  const reason =
    capitals && special
      ? "capital letters or special characters"
      : capitals
        ? "capital letters"
        : "special characters";
  const target = special
    ? `${one ? "a lowercase name" : "lowercase names"} with only letters, numbers and underscores`
    : one
      ? "a lowercase name"
      : "lowercase names";
  const alias =
    columns[0]
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "_")
      .replace(/^_+|_+$/g, "") || "column_name";
  return `${one ? "Column" : "Columns"} ${list} can't be mapped because of ${
    one ? "its" : "their"
  } ${reason}. In SQL mode, quote ${one ? "it" : "each one"} and alias ${
    one ? "it" : "them"
  } to ${target}, like ${names[0]} AS ${alias}.`;
}

// Mapped columns are interpolated unquoted. On warehouses that fold unquoted
// names to lowercase, a capital letter means the column was created quoted.
export function findColumnsNeedingQuotes(
  query: WithColumnMapping,
  fold: UnquotedIdentifierFold | undefined,
): string[] {
  const mapping = query.columnMapping ?? {};
  const mapped = [
    mapping.experimentIdColumn,
    mapping.variationIdColumn,
    mapping.timestampColumn,
    mapping.experimentNameColumn,
    mapping.variationNameColumn,
    ...Object.values(mapping.userIdColumns ?? {}),
  ];
  return [
    ...new Set(
      mapped.filter(
        (c): c is string =>
          !!c &&
          (!PLAIN_COLUMN_NAME.test(c) ||
            (fold === "lower" && c !== c.toLowerCase())),
      ),
    ),
  ];
}

/**
 * The identifier a saved record analyzes on: the stored one, even if its query
 * no longer declares it (analysis then refuses to run), else the query's frozen
 * legacy identifier (`userIdType`). Pick a new record's with
 * parseAssignmentQuerySelection, which also checks the query still declares it.
 */
export function resolveAnalysisIdentifierType(
  query: Pick<ExposureQuery, "userIdType" | "userIdTypes">,
  storedIdentifierType: string | undefined,
): string;
export function resolveAnalysisIdentifierType(
  query: Pick<ExposureQuery, "userIdType" | "userIdTypes"> | undefined,
  storedIdentifierType: string | undefined,
): string | undefined;
export function resolveAnalysisIdentifierType(
  query: Pick<ExposureQuery, "userIdType" | "userIdTypes"> | undefined,
  storedIdentifierType: string | undefined,
): string | undefined {
  if (storedIdentifierType) return storedIdentifierType;
  return query
    ? query.userIdType || getExposureQueryIdentifierTypes(query)[0] || ""
    : undefined;
}

/**
 * The identifier to put in a settings hash: undefined when it's the query's
 * frozen legacy one, so hashes saved before identifiers were stored stay valid.
 */
export function getIdentifierTypeForSettingsHash(
  exposureQueryId: string,
  identifierType: string | undefined,
  exposureQueries: ExposureQueryIdentity[],
): string | undefined {
  const query = exposureQueries.find((q) => q.id === exposureQueryId);
  return identifierType &&
    identifierType !== resolveAnalysisIdentifierType(query, undefined)
    ? identifierType
    : undefined;
}

/**
 * Reads a REST body's grouped assignment query field and its deprecated flat
 * `<field>Id`. Both may be sent, as responses return both, but must agree.
 */
export function parseAssignmentQueryInput(
  assignmentQuery: ApiAssignmentQueryRefInput | undefined,
  deprecatedId: string | undefined,
  field: AssignmentQueryField,
): { id: string | undefined; identifierType: string | undefined } {
  if (
    assignmentQuery &&
    deprecatedId !== undefined &&
    deprecatedId !== assignmentQuery.id
  ) {
    throw new Error(
      `${field}.id and the deprecated ${field}Id name different assignment queries`,
    );
  }
  return {
    id: assignmentQuery?.id ?? deprecatedId,
    identifierType: assignmentQuery?.identifierType ?? undefined,
  };
}

/**
 * Maps a REST body's grouped `exposureQuery` onto the stored flat
 * `exposureQueryId` / `exposureQueryIdentifierType`, keeping every other field.
 * Keys are only set when given, so partial update bodies stay partial.
 */
export function flattenExposureQueryInput<
  T extends {
    exposureQuery?: ApiAssignmentQueryRefInput;
    exposureQueryId?: string;
  },
>(
  body: T,
): Omit<T, "exposureQuery"> & {
  exposureQueryId?: string;
  exposureQueryIdentifierType?: string;
} {
  const { exposureQuery, ...rest } = body;
  const { id, identifierType } = parseAssignmentQueryInput(
    exposureQuery,
    body.exposureQueryId,
    "exposureQuery",
  );
  return {
    ...rest,
    ...(id !== undefined ? { exposureQueryId: id } : {}),
    ...(identifierType ? { exposureQueryIdentifierType: identifierType } : {}),
  };
}

type SelectableExposureQuery = Pick<
  ExposureQuery,
  "id" | "name" | "userIdType" | "userIdTypes" | "projects"
>;

/**
 * Where a selection is used: a single `project`, or `projects` that must all be
 * covered (holdouts). Omit both to skip the check.
 */
export type AssignmentQueryScope = {
  project?: string;
  projects?: string[];
  /**
   * Inherited by queries without their own project scope. Required so a caller
   * can't leave it out and treat those queries as available everywhere.
   */
  datasourceProjects: string[] | undefined;
};

function getAssignmentQueryScopeError(
  query: Pick<ExposureQuery, "id" | "name" | "projects">,
  { project, projects, datasourceProjects }: AssignmentQueryScope,
): string | null {
  const name = query.name || query.id;
  if (projects) {
    if (
      isExposureQueryAvailableForProjects(query, {
        holdoutProjects: projects,
        datasourceProjects,
      })
    ) {
      return null;
    }
    const scopeSource = query.projects?.length
      ? "its own"
      : "its data source's";
    return projects.length
      ? `Assignment query "${name}" isn't available for every project this holdout covers because of ${scopeSource} project scope`
      : `Assignment query "${name}" is limited by ${scopeSource} project scope, so it can't be used by a holdout that covers all projects`;
  }
  if (
    project !== undefined &&
    !isProjectListValidForProject(
      getExposureQueryProjects(query, datasourceProjects),
      project,
    )
  ) {
    return `Assignment query "${name}" isn't available for the selected project`;
  }
  return null;
}

export type ParsedAssignmentQuerySelection<
  Q extends SelectableExposureQuery = SelectableExposureQuery,
> =
  | {
      ok: true;
      /**
       * What to store. Undefined leaves the record implicit, analyzing on the
       * query's frozen legacy identifier.
       */
      identifierType: string | undefined;
      query: Q;
    }
  | { ok: false; error: string };

/**
 * Validates a new or changed selection and returns the identifier to store. An
 * omitted identifier stays implicit while the query declares the one analysis
 * would fall back to (resolveAnalysisIdentifierType), and is rejected once it
 * doesn't rather than moving to another. "requireUnambiguous" also rejects an
 * omission on a query that declares several, with an error listing them.
 */
export function parseAssignmentQuerySelection<
  Q extends SelectableExposureQuery,
>(
  exposureQueries: Q[],
  {
    exposureQueryId,
    identifierType,
    onOmitted,
    field,
    scope,
  }: {
    exposureQueryId: string;
    identifierType?: string;
    onOmitted: "defaultToFirst" | "requireUnambiguous";
    /** The REST field that errors tell the caller to set. */
    field?: string;
    scope?: AssignmentQueryScope;
  },
): ParsedAssignmentQuerySelection<Q> {
  const query = exposureQueries.find((q) => q.id === exposureQueryId);
  if (!query) {
    return {
      ok: false,
      error: `Assignment query "${exposureQueryId}" doesn't exist on this data source`,
    };
  }
  const name = query.name || query.id;
  const scopeError = scope ? getAssignmentQueryScopeError(query, scope) : null;
  if (scopeError) return { ok: false, error: scopeError };
  const declared = getExposureQueryIdentifierTypes(query);
  const identifierField = `${field ? `${field}.` : ""}identifierType`;
  if (identifierType) {
    return declared.includes(identifierType)
      ? { ok: true, identifierType, query }
      : {
          ok: false,
          error: `Assignment query "${name}" doesn't declare the "${identifierType}" identifier type`,
        };
  }
  if (onOmitted === "requireUnambiguous" && declared.length > 1) {
    return {
      ok: false,
      error: `Assignment query "${name}" declares several identifier types (${declared.join(", ")}). Set ${identifierField} to choose one.`,
    };
  }
  const legacyType = resolveAnalysisIdentifierType(query, undefined);
  if (!legacyType) {
    return {
      ok: false,
      error: `Assignment query "${name}" doesn't declare any identifier types`,
    };
  }
  return declared.includes(legacyType)
    ? { ok: true, identifierType: undefined, query }
    : {
        ok: false,
        error: `Assignment query "${name}" no longer declares its default identifier type "${legacyType}". Set ${identifierField} to choose one.`,
      };
}

/**
 * API shape of a stored assignment query selection. Legacy records (no stored
 * identifier) report their query's legacy identifier; null when that can't be
 * resolved, or no query is selected.
 */
export function toApiAssignmentQueryRef(
  id: string,
  storedIdentifierType: string | undefined,
  exposureQueries: ExposureQueryIdentity[],
): ApiAssignmentQueryRef {
  const identifierType = id
    ? resolveAnalysisIdentifierType(
        exposureQueries.find((q) => q.id === id),
        storedIdentifierType,
      )
    : undefined;
  return { id, identifierType: identifierType || null };
}

export type AssignmentQuerySelection = {
  datasource: string;
  exposureQueryId: string;
  identifierType?: string;
};

/**
 * Whether two selections analyze on the same thing. An unset identifier means
 * the query's legacy one, so echoing that resolved value back is the same.
 * Without the query, only identical raw identifiers count as the same.
 */
export function isSameAssignmentQuerySelection(
  previous: AssignmentQuerySelection,
  next: AssignmentQuerySelection,
  exposureQueries: ExposureQueryIdentity[],
): boolean {
  if (
    previous.datasource !== next.datasource ||
    previous.exposureQueryId !== next.exposureQueryId
  ) {
    return false;
  }
  const previousType = previous.identifierType || undefined;
  const nextType = next.identifierType || undefined;
  if (previousType === nextType) return true;
  const query = exposureQueries.find((q) => q.id === next.exposureQueryId);
  return (
    resolveAnalysisIdentifierType(query, previousType) ===
    resolveAnalysisIdentifierType(query, nextType)
  );
}

/**
 * `next`, keeping `previous`'s identifier when it names the same query without
 * one, so a partial update doesn't drop the stored identifier.
 */
export function withKeptIdentifierType(
  previous: AssignmentQuerySelection | null,
  next: AssignmentQuerySelection,
): AssignmentQuerySelection {
  const sameQuery =
    previous?.datasource === next.datasource &&
    previous?.exposureQueryId === next.exposureQueryId;
  return {
    ...next,
    identifierType:
      next.identifierType ||
      (sameQuery ? previous?.identifierType : undefined) ||
      undefined,
  };
}

export type AssignmentQuerySelectionChange =
  | { ok: true; identifierType: string | undefined; changed: boolean }
  | { ok: false; error: string };

/**
 * The identifier to store when `next` replaces `previous` (null on create).
 * When `next` names the same query without an identifier, the stored one is
 * kept (withKeptIdentifierType). An unchanged selection keeps `previous`'s
 * stored value without re-validating it: echoing an implicit record's resolved
 * identifier leaves it implicit, and a query that drifted since doesn't block
 * unrelated edits. A new or changed selection goes through
 * parseAssignmentQuerySelection.
 */
export function resolveAssignmentQuerySelectionChange(
  exposureQueries: SelectableExposureQuery[],
  {
    previous,
    next,
    onOmitted,
    field,
    scope,
  }: {
    previous: AssignmentQuerySelection | null;
    next: AssignmentQuerySelection;
    onOmitted: "defaultToFirst" | "requireUnambiguous";
    field?: string;
    /** Only checked for a new or changed selection. */
    scope?: AssignmentQueryScope;
  },
): AssignmentQuerySelectionChange {
  const kept = withKeptIdentifierType(previous, next);
  if (
    previous &&
    isSameAssignmentQuerySelection(previous, kept, exposureQueries)
  ) {
    return {
      ok: true,
      identifierType: previous.identifierType || undefined,
      changed: false,
    };
  }
  const parsed = parseAssignmentQuerySelection(exposureQueries, {
    exposureQueryId: kept.exposureQueryId,
    identifierType: kept.identifierType,
    onOmitted,
    field,
    scope,
  });
  return parsed.ok
    ? { ok: true, identifierType: parsed.identifierType, changed: true }
    : parsed;
}

/** A query's own projects, else its data source's. Empty means all projects. */
export function getExposureQueryProjects(
  query: Pick<ExposureQuery, "projects">,
  datasourceProjects: string[] | undefined,
): string[] {
  return query.projects?.length ? query.projects : (datasourceProjects ?? []);
}

/**
 * The assignment queries whose projects the user can read. A data source
 * response only includes these.
 */
export function getReadableExposureQueries<
  Q extends Pick<ExposureQuery, "projects">,
>(
  queries: Q[],
  datasourceProjects: string[] | undefined,
  canReadProjects: (projects: string[]) => boolean,
): Q[] {
  return queries.filter((q) =>
    canReadProjects(getExposureQueryProjects(q, datasourceProjects)),
  );
}

/**
 * A save only sends back the assignment queries the user was shown, so the
 * saved ones they can't read are put back unchanged. Each goes right after the
 * closest query before it in the saved list that was submitted again, or first
 * if there is none, so it keeps its place among the visible ones. A repeated id
 * is matched in order, as in getChangedExposureQueries, so an unchanged visible
 * list gives back the saved list. Returns `submitted` itself when there are
 * none.
 *
 * An unreadable query isn't put back when the submitted list uses its id more
 * times than the readable saved queries do. The submitted list then stands in
 * for it, so the change checks see it changed or removed and refuse the save,
 * and a list that already holds it isn't given a second copy.
 */
export function withUnreadableExposureQueries<
  Q extends Pick<ExposureQuery, "id" | "projects">,
>(
  saved: Q[],
  submitted: Q[],
  datasourceProjects: string[] | undefined,
  canReadProjects: (projects: string[]) => boolean,
): Q[] {
  // The nth query with an id, so repeated ids are told apart.
  const occurrences = () => {
    const counts = new Map<string, number>();
    return (id: string) => {
      const n = counts.get(id) ?? 0;
      counts.set(id, n + 1);
      return `${n}:${id}`;
    };
  };
  const isReadable = (q: Q) =>
    canReadProjects(getExposureQueryProjects(q, datasourceProjects));
  const submittedKeys = new Set<string>();
  const submittedCounts = new Map<string, number>();
  const nextSubmitted = occurrences();
  for (const q of submitted) {
    if (!q.id) continue;
    submittedKeys.add(nextSubmitted(q.id));
    submittedCounts.set(q.id, (submittedCounts.get(q.id) ?? 0) + 1);
  }
  const readableCounts = new Map<string, number>();
  for (const q of saved) {
    if (q.id && isReadable(q)) {
      readableCounts.set(q.id, (readableCounts.get(q.id) ?? 0) + 1);
    }
  }
  const isNamedBySubmitted = (id: string) =>
    (submittedCounts.get(id) ?? 0) > (readableCounts.get(id) ?? 0);
  // Unreadable queries keyed by the occurrence they follow; null means first.
  const after = new Map<string | null, Q[]>();
  let anchor: string | null = null;
  const nextSaved = occurrences();
  for (const q of saved) {
    if (isReadable(q)) {
      const key = q.id ? nextSaved(q.id) : null;
      if (key !== null && submittedKeys.has(key)) anchor = key;
      continue;
    }
    if (q.id && isNamedBySubmitted(q.id)) continue;
    const group = after.get(anchor);
    if (group) group.push(q);
    else after.set(anchor, [q]);
  }
  if (!after.size) return submitted;
  const merged = [...(after.get(null) ?? [])];
  const nextMerged = occurrences();
  for (const q of submitted) {
    merged.push(q);
    if (!q.id) continue;
    const key = nextMerged(q.id);
    const group = after.get(key);
    if (!group) continue;
    merged.push(...group);
    after.delete(key);
  }
  return merged;
}

/**
 * For resources spanning several projects (holdouts): the query must be usable
 * by every one of them. A holdout with no projects covers all projects, so only
 * a query unrestricted on both itself and its data source qualifies.
 */
export function isExposureQueryAvailableForProjects(
  query: Pick<ExposureQuery, "projects">,
  {
    holdoutProjects,
    datasourceProjects,
  }: { holdoutProjects: string[]; datasourceProjects: string[] | undefined },
): boolean {
  return isResourceAvailableTo(
    { projects: getExposureQueryProjects(query, datasourceProjects) },
    { projects: holdoutProjects },
  );
}

export type ExposureQueryProjectScopeViolation = {
  name: string;
  /** The query's projects that the data source doesn't cover. */
  projects: string[];
};

/**
 * Each query's own projects must be a subset of the data source's. Empty
 * data source projects means all projects; a query with none inherits them.
 */
export function getExposureQueryProjectScopeViolations(
  exposureQueries: Pick<ExposureQuery, "name" | "projects">[],
  datasourceProjects: string[],
): ExposureQueryProjectScopeViolation[] {
  if (!datasourceProjects.length) return [];
  return exposureQueries.flatMap((query) => {
    const projects = (query.projects ?? []).filter(
      (project) => !datasourceProjects.includes(project),
    );
    return projects.length ? [{ name: query.name, projects }] : [];
  });
}

/**
 * Explains the violations from the side the user acted on: Projects removed
 * from the data source, or a query scoped beyond it. `previousDatasourceProjects`
 * is set only when the save changes the data source's projects.
 */
export function getExposureQueryProjectScopeError(
  violations: ExposureQueryProjectScopeViolation[],
  {
    projectNames,
    previousDatasourceProjects,
  }: {
    projectNames: Map<string, string>;
    previousDatasourceProjects?: string[];
  },
): string {
  const nameOf = (id: string) => projectNames.get(id) ?? id;
  const wasDropped = (id: string) =>
    previousDatasourceProjects !== undefined &&
    (!previousDatasourceProjects.length ||
      previousDatasourceProjects.includes(id));
  const quoted = (names: string[]) => names.map((n) => `"${n}"`).join(", ");
  const queriesUsing = (id: string) =>
    violations.filter((v) => v.projects.includes(id)).map((v) => v.name);

  const messages: string[] = [];
  const dropped = [
    ...new Set(violations.flatMap((v) => v.projects).filter(wasDropped)),
  ];
  if (dropped.length === 1) {
    const name = nameOf(dropped[0]);
    messages.push(
      `Can't remove ${name} from this Data Source while assignment queries are scoped to it: ${quoted(queriesUsing(dropped[0]))}. Remove ${name} from those queries first.`,
    );
  } else if (dropped.length > 1) {
    const list = dropped
      .map((id) => `${nameOf(id)} (${quoted(queriesUsing(id))})`)
      .join("; ");
    messages.push(
      `Can't remove these Projects from this Data Source while assignment queries are scoped to them: ${list}. Remove those Projects from the queries first.`,
    );
  }
  for (const violation of violations) {
    const outside = violation.projects.filter((id) => !wasDropped(id));
    if (!outside.length) continue;
    messages.push(
      `Assignment query "${violation.name}" is scoped to ${outside.map(nameOf).join(", ")}, which ${outside.length === 1 ? "isn't one of" : "aren't among"} this Data Source's Projects.`,
    );
  }
  return messages.join(" ");
}

/**
 * Throws rather than let analysis run on an identifier the query no longer
 * returns, including a legacy record whose frozen identifier was removed.
 */
export function assertExposureQueryDeclaresIdentifierType(
  query: ExposureQueryIdentity & Pick<ExposureQuery, "name">,
  storedIdentifierType: string | undefined,
): void {
  const identifierType = resolveAnalysisIdentifierType(
    query,
    storedIdentifierType,
  );
  if (!identifierType) return;
  if (!getExposureQueryIdentifierTypes(query).includes(identifierType)) {
    throw new Error(
      `Assignment query "${query.name || query.id}" no longer declares the "${identifierType}" identifier type. Choose an assignment query that declares it, or a different identifier type, before running analysis.`,
    );
  }
}

/**
 * The SQL builders' input for a saved record: refuses a query that no longer
 * declares the identifier the record analyzes on, then pairs its SQL with that
 * identifier.
 */
export function resolveExposureQueryForAnalysis(
  query: Pick<
    ExposureQuery,
    "id" | "name" | "query" | "userIdType" | "userIdTypes"
  > &
    WithColumnMapping,
  storedIdentifierType: string | undefined,
): ResolvedExposureQuery {
  assertExposureQueryDeclaresIdentifierType(query, storedIdentifierType);
  return {
    query: query.query,
    identifierType: resolveAnalysisIdentifierType(query, storedIdentifierType),
    columnMapping: query.columnMapping,
  };
}

type ClusterSubUnitDataSource = Pick<DataSourceInterface, "type"> & {
  settings?: Pick<DataSourceSettings, "userIdTypes">;
};

/**
 * Managed Warehouse queries each declare one identifier, but every one of
 * them returns a column for each of the warehouse's identifiers.
 */
export function getClusterSubUnitIdentifierTypes(
  query: Pick<ExposureQuery, "userIdType" | "userIdTypes">,
  datasource: ClusterSubUnitDataSource | null | undefined,
  clusterIdentifierType: string | undefined,
): string[] {
  const types =
    datasource && isManagedWarehouse(datasource)
      ? (datasource.settings?.userIdTypes ?? []).map((t) => t.userIdType)
      : getExposureQueryIdentifierTypes(query);
  return types.filter((type) => type !== clusterIdentifierType);
}

export function getClusterSubUnitMissingError(
  query: Pick<ExposureQuery, "id" | "name">,
  datasource: ClusterSubUnitDataSource | null | undefined,
  subUnitIdentifierType: string,
): string {
  return datasource && isManagedWarehouse(datasource)
    ? `This Data Source doesn't have the subunit identifier type "${subUnitIdentifierType}".`
    : `Assignment query "${query.name || query.id}" doesn't declare the subunit identifier type "${subUnitIdentifierType}".`;
}

type ClusterIdentifierValidation = { ok: true } | { ok: false; error: string };

export function validateClusterExperimentIdentifiers(
  query: SelectableExposureQuery | undefined,
  datasource: ClusterSubUnitDataSource | null | undefined,
  clusterIdentifierType: string | undefined,
  subUnitIdentifierType: string | undefined,
): ClusterIdentifierValidation {
  if (!query) {
    return {
      ok: false,
      error:
        "Cluster experiments require an assignment query that declares both the cluster and subunit identifier types.",
    };
  }
  if (!clusterIdentifierType) {
    return {
      ok: false,
      error: "Cluster experiments require a cluster identifier type.",
    };
  }
  if (!subUnitIdentifierType) {
    return {
      ok: false,
      error: "Cluster experiments require a subunit identifier type.",
    };
  }
  if (clusterIdentifierType === subUnitIdentifierType) {
    return {
      ok: false,
      error:
        "The cluster identifier type and the subunit identifier type must be different.",
    };
  }
  const name = query.name || query.id;
  if (!getExposureQueryIdentifierTypes(query).includes(clusterIdentifierType)) {
    return {
      ok: false,
      error: `Assignment query "${name}" doesn't declare the cluster identifier type "${clusterIdentifierType}".`,
    };
  }
  if (
    !getClusterSubUnitIdentifierTypes(
      query,
      datasource,
      clusterIdentifierType,
    ).includes(subUnitIdentifierType)
  ) {
    return {
      ok: false,
      error: getClusterSubUnitMissingError(
        query,
        datasource,
        subUnitIdentifierType,
      ),
    };
  }
  return { ok: true };
}

/**
 * Assignment queries added, changed or removed between two lists, matched by
 * id. A repeated id is matched in order: the first query with that id in the
 * new list against the first saved one, and so on. Validation errors are
 * written by the server, so they don't count.
 */
export function getChangedExposureQueries<
  Q extends { id?: string; error?: unknown },
>(previous: Q[], next: Q[]): { previous: Q | null; next: Q | null }[] {
  const byId = new Map<string, Q[]>();
  for (const query of previous) {
    if (!query.id) continue;
    byId.set(query.id, [...(byId.get(query.id) ?? []), query]);
  }
  const changes: { previous: Q | null; next: Q | null }[] = [];
  for (const query of next) {
    const before = query.id ? byId.get(query.id)?.shift() : undefined;
    if (!before || !isEqual(omit(before, "error"), omit(query, "error"))) {
      changes.push({ previous: before ?? null, next: query });
    }
  }
  for (const removed of [...byId.values()].flat()) {
    changes.push({ previous: removed, next: null });
  }
  return changes;
}

/**
 * A member who can't edit the whole data source gets server ids for the
 * assignment queries they add, so an added query can't take over the id of a
 * saved one in Projects they can't edit.
 */
export function assignServerIdsToAddedExposureQueries<
  Q extends { id?: string; error?: unknown },
>(
  saved: Q[],
  next: Q[],
  canUpdateDataSourceSettings: boolean,
  generateId: () => string,
): Q[] {
  if (canUpdateDataSourceSettings) return next;
  const added = new Set(
    getChangedExposureQueries(saved, next)
      .filter((change) => !change.previous)
      .map((change) => change.next),
  );
  return next.map((query) =>
    added.has(query) ? { ...query, id: generateId() } : query,
  );
}

/**
 * Saved assignment queries with the given id. Ids are meant to be unique, but
 * older saves could repeat one, and analysis looks queries up by id, so a
 * change to one of them affects them all.
 */
export function getSavedQueriesSharingId<Q extends { id?: string }>(
  saved: Q[],
  id: string | undefined,
): Q[] {
  return id ? saved.filter((q) => q.id === id) : [];
}

/**
 * Settings with the assignment queries left out, normalized as JSON so values
 * round-tripped through the client compare equal.
 */
function withoutExposureQueries(settings: DataSourceSettings | undefined) {
  return JSON.parse(
    JSON.stringify({
      ...settings,
      queries: omit(settings?.queries ?? {}, "exposure"),
    }),
  );
}

/**
 * What a data source save changes, for permission checks. Any body field other
 * than `settings`, including ones added to the endpoint later, counts as a
 * change beyond the assignment queries.
 */
export function getDataSourceSaveChanges(
  datasource: { settings?: DataSourceSettings },
  {
    settings,
    ...otherFields
  }: { settings?: DataSourceSettings; [field: string]: unknown },
): {
  changesOtherFields: boolean;
  exposureQueryChanges: {
    previous: ExposureQuery | null;
    next: ExposureQuery | null;
  }[];
} {
  return {
    changesOtherFields:
      Object.keys(otherFields).length > 0 ||
      (settings !== undefined &&
        !isEqual(
          withoutExposureQueries(settings),
          withoutExposureQueries(datasource.settings),
        )),
    exposureQueryChanges: settings
      ? getChangedExposureQueries(
          datasource.settings?.queries?.exposure ?? [],
          settings.queries?.exposure ?? [],
        )
      : [],
  };
}

/** Of `exposureQueries`, those usable by a record in `project`. */
export function getExposureQueriesForProject(
  exposureQueries: ExposureQuery[],
  project: string | undefined,
  datasourceProjects: string[] | undefined,
): ExposureQuery[] {
  return exposureQueries.filter((q) =>
    isProjectListValidForProject(
      getExposureQueryProjects(q, datasourceProjects),
      project,
    ),
  );
}

/**
 * Hash attribute -> identifier types linked to it in the data source's
 * identifier settings. An empty map means the org has configured no linkages,
 * which callers use to suppress hash-attribute grouping entirely. Managed
 * warehouses link by their fixed attribute -> identifier mapping instead.
 */
export function getHashAttributeIdentifierTypeMap(
  datasource: Pick<DataSourceInterface, "type" | "settings"> | null | undefined,
): Map<string, string[]> {
  if (datasource?.type === "growthbook_clickhouse") {
    return new Map(
      [...getManagedWarehouseAttributeIdentifierMap(datasource.settings)].map(
        ([attribute, identifier]) => [attribute, [identifier]],
      ),
    );
  }
  const map = new Map<string, string[]>();
  for (const userIdType of datasource?.settings?.userIdTypes ?? []) {
    for (const attribute of userIdType.attributes ?? []) {
      map.set(attribute, [
        ...(map.get(attribute) ?? []),
        userIdType.userIdType,
      ]);
    }
  }
  return map;
}

/**
 * Derived from the queries rather than the data source's identifier list so
 * every option has a query behind it.
 */
export function getSelectableIdentifierTypes(
  exposureQueries: ExposureQuery[],
): string[] {
  const identifierTypes = new Set<string>();
  for (const query of exposureQueries) {
    for (const identifierType of getExposureQueryIdentifierTypes(query)) {
      identifierTypes.add(identifierType);
    }
  }
  return [...identifierTypes];
}

/** The selectable identifiers `hashAttribute` links to. */
export function getLinkedIdentifierTypes({
  identifierTypes,
  hashAttributeIdentifierTypeMap,
  hashAttribute,
}: {
  identifierTypes: string[];
  hashAttributeIdentifierTypeMap: Map<string, string[]>;
  hashAttribute: string | undefined;
}): string[] {
  return (hashAttributeIdentifierTypeMap.get(hashAttribute ?? "") ?? []).filter(
    (identifierType) => identifierTypes.includes(identifierType),
  );
}

/**
 * The identifier and assignment query a template's "match the hash attribute"
 * gives one rule, or null when the attribute's link is missing or unclear and
 * the template's stored pair applies. The stored query is kept when it declares
 * the linked identifier.
 */
export function resolveIdentifierFromHashAttribute({
  exposureQueries,
  hashAttributeIdentifierTypeMap,
  hashAttribute,
  storedExposureQueryId,
}: {
  exposureQueries: ExposureQuery[];
  hashAttributeIdentifierTypeMap: Map<string, string[]>;
  hashAttribute: string | undefined;
  storedExposureQueryId?: string;
}): { identifierType: string; exposureQueryId: string } | null {
  const linked = getLinkedIdentifierTypes({
    identifierTypes: getSelectableIdentifierTypes(exposureQueries),
    hashAttributeIdentifierTypeMap,
    hashAttribute,
  });
  if (linked.length !== 1) return null;
  const declaring = exposureQueries.filter((q) =>
    getExposureQueryIdentifierTypes(q).includes(linked[0]),
  );
  const query =
    declaring.find((q) => q.id === storedExposureQueryId) ?? declaring[0];
  return query
    ? { identifierType: linked[0], exposureQueryId: query.id }
    : null;
}
