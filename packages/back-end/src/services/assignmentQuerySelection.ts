// Assignment query selection checks for models and handlers. Keep this module's
// runtime imports to shared/util: services/datasource pulls in every warehouse
// integration, and models importing it form an import cycle.
import type {
  DataSourceInterface,
  ExposureQuery,
} from "shared/types/datasource";
import type { ExperimentInterface } from "shared/types/experiment";
import type {
  ApiAssignmentQueryRefInput,
  FeatureRule,
  RampMonitoringConfig,
  RampStartAction,
  RampTemplateMonitoringConfig,
} from "shared/validators";
import {
  apiMonitoringConfigToInternal,
  AssignmentQueryScope,
  AssignmentQuerySelection,
  isSameAssignmentQuerySelection,
  parseAssignmentQuerySelection,
  resolveAssignmentQuerySelectionChange,
  resolveTemplateMonitoringConfig,
  toMonitoringSelection,
  withKeptIdentifierType,
} from "shared/util";
import {
  expandMetricGroups,
  getFactMetricFactTableIds,
  getUnjoinableMetricNames,
  isFactMetric,
} from "shared/experiments";
import type { ReqContext } from "back-end/types/request";
import type { ApiReqContext } from "back-end/types/api";

/** A scope whose data source projects are filled in from the loaded data source. */
export type RecordAssignmentQueryScope = Omit<
  AssignmentQueryScope,
  "datasourceProjects"
>;

/** Queries without their own projects inherit the data source's. */
function withDatasourceProjects(
  scope: RecordAssignmentQueryScope | undefined,
  datasource: DataSourceInterface,
): AssignmentQueryScope | undefined {
  return scope && { ...scope, datasourceProjects: datasource.projects };
}

/**
 * Where an experiment uses its query: its project, or for a holdout's
 * experiment, which has no project, every project the holdout covers.
 */
export async function getExperimentAssignmentQueryScope(
  context: ReqContext | ApiReqContext,
  experiment: Pick<ExperimentInterface, "id" | "type">,
  project: string,
): Promise<RecordAssignmentQueryScope> {
  if (experiment.type !== "holdout") return { project };
  const holdout = await context.models.holdout.getByExperimentId(experiment.id);
  if (!holdout) throw new Error("Could not find this experiment's holdout");
  return { projects: holdout.projects };
}

/**
 * Whether `next` changes `previous` (always when `previous` is null), with the
 * data source to validate it against. The data source is null when there's no
 * data source or query to check; analysis surfaces that instead. Reads the
 * request's data source cache before bypassing read scope, so a selection the
 * caller may edit is checked even when they can't read the data source.
 */
export async function loadChangedAssignmentQuerySelection(
  context: ReqContext | ApiReqContext,
  previous: AssignmentQuerySelection | null,
  next: AssignmentQuerySelection,
): Promise<
  { changed: false } | { changed: true; datasource: DataSourceInterface | null }
> {
  if (previous && isSameAssignmentQuerySelection(previous, next, [])) {
    return { changed: false };
  }
  if (!next.datasource || !next.exposureQueryId) {
    return { changed: true, datasource: null };
  }
  const datasource =
    context.foreignRefs.datasource.get(next.datasource) ??
    (await context.dangerouslyGetDataSourceByIdBypassPermission(
      next.datasource,
    ));
  if (!datasource) return { changed: true, datasource: null };
  if (
    previous &&
    isSameAssignmentQuerySelection(
      previous,
      next,
      datasource.settings.queries?.exposure ?? [],
    )
  ) {
    return { changed: false };
  }
  return { changed: true, datasource };
}

/**
 * Runs resolveAssignmentQuerySelectionChange against the data source of `next`,
 * loaded as in loadChangedAssignmentQuerySelection, and throws on an invalid
 * change. With no data source or query to check, the kept identifier passes
 * through unvalidated.
 */
export async function resolveAssignmentQueryIdentifier(
  context: ReqContext | ApiReqContext,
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
    field?: "assignmentQuery" | "exposureQuery";
    /**
     * Where the record uses the query. Omit to skip the project check. Pass a
     * function when finding the scope costs a lookup, so it only runs for a
     * changed selection.
     */
    scope?:
      | RecordAssignmentQueryScope
      | (() => Promise<RecordAssignmentQueryScope>);
  },
): Promise<{ identifierType: string | undefined; changed: boolean }> {
  const kept = withKeptIdentifierType(previous, next);
  const selection = await loadChangedAssignmentQuerySelection(
    context,
    previous,
    kept,
  );
  if (!selection.changed) {
    return {
      identifierType: previous?.identifierType || undefined,
      changed: false,
    };
  }
  if (!selection.datasource) {
    return { identifierType: kept.identifierType, changed: false };
  }
  const result = resolveAssignmentQuerySelectionChange(
    selection.datasource.settings.queries?.exposure ?? [],
    {
      previous,
      next: kept,
      onOmitted,
      field,
      scope: withDatasourceProjects(
        typeof scope === "function" ? await scope() : scope,
        selection.datasource,
      ),
    },
  );
  if (!result.ok) throw new Error(result.error);
  return result;
}

/**
 * Only a changed selection is validated, so a record whose query later drifted
 * can still save unrelated edits.
 */
export async function assertValidAssignmentQuerySelectionChange(
  context: ReqContext | ApiReqContext,
  previous: AssignmentQuerySelection | null,
  next: AssignmentQuerySelection,
  /** Where the record uses the query. Omit to skip the project check. */
  scope?: RecordAssignmentQueryScope,
): Promise<void> {
  const selection = await loadChangedAssignmentQuerySelection(
    context,
    previous,
    next,
  );
  if (!selection.changed || !selection.datasource) return;
  const parsed = parseAssignmentQuerySelection(
    selection.datasource.settings.queries?.exposure ?? [],
    {
      exposureQueryId: next.exposureQueryId,
      identifierType: next.identifierType,
      onOmitted: "defaultToFirst",
      scope: withDatasourceProjects(scope, selection.datasource),
    },
  );
  if (!parsed.ok) throw new Error(parsed.error);
}

/**
 * The data source's exposure queries, for resolving legacy records'
 * identifiers. Reads the request's data source cache, so serializing a list
 * loads data sources once.
 */
export async function getExposureQueriesForDatasource(
  context: ReqContext | ApiReqContext,
  datasourceId: string,
): Promise<ExposureQuery[]> {
  if (!datasourceId) return [];
  await context.populateForeignRefs({ datasource: [datasourceId] });
  return (
    context.foreignRefs.datasource.get(datasourceId)?.settings?.queries
      ?.exposure ?? []
  );
}

/**
 * Converts a REST monitoring config to the stored flat shape. A new or changed
 * selection gets the identifier it resolves to; an unchanged one keeps the
 * stored identifier. The config is replaced whole, so an implicit selection
 * omits the key rather than persisting an undefined.
 */
export async function resolveApiMonitoringConfig<
  T extends {
    datasourceId: string;
    exposureQuery?: ApiAssignmentQueryRefInput;
    exposureQueryId?: string;
  },
>(
  context: ReqContext | ApiReqContext,
  mc: T,
  previous: RampMonitoringConfig | null | undefined,
) {
  const { exposureQueryIdentifierType, ...rest } =
    apiMonitoringConfigToInternal(mc, previous);
  const { identifierType } = await resolveAssignmentQueryIdentifier(context, {
    previous: previous ? toMonitoringSelection(previous) : null,
    next: {
      datasource: rest.datasourceId,
      exposureQueryId: rest.exposureQueryId,
      identifierType: exposureQueryIdentifierType,
    },
    onOmitted: "requireUnambiguous",
    field: "exposureQuery",
  });
  return identifierType === undefined
    ? rest
    : { ...rest, exposureQueryIdentifierType: identifierType };
}

/** A template's monitoring config as `rule` gets it. */
export async function getTemplateMonitoringConfigForRule(
  context: ReqContext | ApiReqContext,
  config: RampTemplateMonitoringConfig | null | undefined,
  {
    project,
    rule,
    startActions,
  }: {
    project: string | undefined;
    rule: FeatureRule | undefined;
    startActions: RampStartAction[] | undefined;
  },
): Promise<RampMonitoringConfig | undefined> {
  if (!config) return undefined;
  if (config.identifierFromHashAttribute) {
    await context.populateForeignRefs({ datasource: [config.datasourceId] });
  }
  // The ramp buckets on the attribute its start actions set, if any.
  const startHashAttribute = startActions?.find((a) => a.patch.hashAttribute)
    ?.patch.hashAttribute;
  return resolveTemplateMonitoringConfig(config, {
    project,
    hashAttribute:
      startHashAttribute ??
      (rule && "hashAttribute" in rule ? rule.hashAttribute : undefined),
    datasource: context.foreignRefs.datasource.get(config.datasourceId),
  });
}

// The template's metrics were picked for its stored identifier; one that can't
// join the rule's would be skipped at analysis without an error.
export async function getTemplateMetricsWarning(
  context: ReqContext | ApiReqContext,
  config: RampTemplateMonitoringConfig | null | undefined,
  options: Parameters<typeof getTemplateMonitoringConfigForRule>[2],
): Promise<string | null> {
  if (!config?.identifierFromHashAttribute) return null;
  const resolved = await getTemplateMonitoringConfigForRule(
    context,
    config,
    options,
  );
  const metricIds = [
    ...(resolved?.guardrailMetricIds ?? []),
    ...(resolved?.signalMetricIds ?? []),
  ];
  if (
    !resolved ||
    resolved.exposureQueryIdentifierType ===
      config.exposureQueryIdentifierType ||
    !metricIds.length
  ) {
    return null;
  }
  const [{ getFactTablesByIds }, { joinList }] = await Promise.all([
    import("back-end/src/models/FactTableModel"),
    import("back-end/src/util/errors"),
  ]);
  // Only the metrics and fact tables in play: an org can have thousands.
  const metricGroups = await context.models.metricGroups.getAll();
  const ids = [...new Set(expandMetricGroups(metricIds, metricGroups))];
  await context.populateForeignRefs({ metric: ids });
  const factTables = await getFactTablesByIds(context, [
    ...new Set(
      ids.flatMap((id) => {
        const metric = context.foreignRefs.metric.get(id);
        return metric && isFactMetric(metric)
          ? getFactMetricFactTableIds(metric)
          : [];
      }),
    ),
  ]);
  const names = getUnjoinableMetricNames({
    metricIds,
    identifierType: resolved.exposureQueryIdentifierType,
    datasourceSettings: context.foreignRefs.datasource.get(config.datasourceId)
      ?.settings,
    metricGroups,
    getMetricById: (id) => context.foreignRefs.metric.get(id),
    getFactTableById: (id) => factTables.find((t) => t.id === id),
  });
  if (!names.length) return null;
  return `${joinList(names)} can't be analyzed by ${resolved.exposureQueryIdentifierType}, the identifier this rule's hash attribute links to, so ${names.length === 1 ? "it" : "they"} won't trigger a rollback or pause`;
}
