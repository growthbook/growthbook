import { FilterQuery } from "mongoose";
import { isEqual, omit } from "lodash";
import {
  DEFAULT_LOSE_RISK_THRESHOLD,
  DEFAULT_PROPER_PRIOR_STDDEV,
  DEFAULT_TARGET_MDE,
  DEFAULT_WIN_RISK_THRESHOLD,
} from "shared/constants";
import {
  getAggregateFilters,
  getCompatibleFunnelAutoSliceColumns,
  getSelectedColumnDatatype,
  isFactCompoundMetric,
  isFactFunnelMetric,
} from "shared/experiments";
import { getFunnelRuleViolations } from "shared/funnels";
import { UpdateProps } from "shared/types/base-model";
import {
  factMetricValidator,
  ApiFactMetric,
  validateFactMetricCapping,
  isExternallyManaged,
  externallyManagedError,
  MAX_COMPOUND_FACT_TABLES,
} from "shared/validators";
import {
  ColumnRef,
  CompoundFactMetricInterface,
  FactMetricInterface,
  FactMetricType,
  FactTableInterface,
  FunnelFactMetricInterface,
  LegacyColumnRef,
  LegacyFactMetricInterface,
  RowFilter,
  StandardFactMetricInterface,
} from "shared/types/fact-table";
import { DEFAULT_CONVERSION_WINDOW_HOURS } from "back-end/src/util/secrets";
import { promiseAllChunks } from "back-end/src/util/promise";
import { getSourceIntegrationObject } from "back-end/src/services/datasource";
import {
  getNetNewSqlExprRowFilters,
  validateFactMetricRowFilterSql,
} from "back-end/src/services/factMetricRowFilterValidation";
import {
  projectFilterQuery,
  readableProjectsClause,
} from "back-end/src/util/mongo.util";
import { validateAggregationSpecification } from "back-end/src/services/factMetricAggregationValidation";
import { healPriorSettings } from "back-end/src/util/priors";
import { CasConflictError, Context, MakeModelClass } from "./BaseModel";
import { getDataSourceById } from "./DataSourceModel";
import { getFactTableMap } from "./FactTableModel";

const BaseClass = MakeModelClass({
  schema: factMetricValidator,
  collectionName: "factmetrics",
  affectsDefinitionsVersion: true,
  definitionsVersionProjectField: "projects",
  idPrefix: "fact__",
  auditLog: {
    entity: "metric",
    createEvent: "metric.create",
    updateEvent: "metric.update",
    deleteEvent: "metric.delete",
  },
  globallyUniquePrimaryKeys: false,
  readonlyFields: ["datasource"],
  defaultValues: {
    owner: "",
    tags: [],
  },
  // Compound indexes for API list filtering
  additionalIndexes: [
    { fields: { organization: 1, datasource: 1 } },
    { fields: { organization: 1, "numerator.factTableId": 1 } },
    { fields: { organization: 1, "funnelSettings.steps.factTableId": 1 } },
    {
      fields: {
        organization: 1,
        "compoundSettings.components.factTableId": 1,
      },
    },
  ],
});

// extra checks on user filter
function validateUserFilter({
  metricType,
  numerator,
  factTable,
}: {
  metricType: FactMetricType;
  numerator: ColumnRef;
  factTable: FactTableInterface;
}): void {
  // error if one is specified but not the other
  if (!!numerator.aggregateFilter !== !!numerator.aggregateFilterColumn) {
    throw new Error(
      `Must specify both "aggregateFilter" and "aggregateFilterColumn" or neither.`,
    );
  }

  // error if metric type is not retention, proportion, or ratio
  if (
    metricType !== "retention" &&
    metricType !== "proportion" &&
    metricType !== "ratio"
  ) {
    throw new Error(
      `Aggregate filter is only supported for retention, proportion, and ratio metrics.`,
    );
  }

  if (numerator.aggregateFilterColumn) {
    // error if column is not numeric or $$count
    const columnType = getSelectedColumnDatatype({
      factTable,
      column: numerator.aggregateFilterColumn,
    });
    if (
      !(
        columnType === "number" || numerator.aggregateFilterColumn === "$$count"
      )
    ) {
      throw new Error(
        `Aggregate filter column '${numerator.aggregateFilterColumn}' must be a numeric column or "$$count".`,
      );
    }

    // error if filter is not valid
    getAggregateFilters({
      columnRef: numerator,
      column: numerator.aggregateFilterColumn,
      ignoreInvalid: false,
    });
  }
}

// Existence is not checked: the replaced metric is often deleted later, and
// failing validation then would make the surviving metric un-editable.
function validateReplaces({ id, replaces }: FactMetricInterface): void {
  if (!replaces?.length) return;

  if (replaces.includes(id)) {
    throw new Error("A metric cannot replace itself");
  }
}

function denominatorRequiredByMetricType(metricType: FactMetricType): boolean {
  switch (metricType) {
    case "mean":
    case "dailyParticipation":
    case "quantile":
    case "retention":
    case "proportion":
    case "funnel":
    case "compound":
      return false;
    case "ratio":
      return true;
  }
}

function validateSavedFilterIds({
  columnRef,
  factTable,
  filterType,
}: {
  columnRef: ColumnRef;
  factTable: FactTableInterface;
  filterType: "numerator" | "denominator";
}): void {
  if (!columnRef.rowFilters?.length) return;

  for (const filter of columnRef.rowFilters) {
    const filterId = filter.values?.[0];
    if (
      filter.operator === "saved_filter" &&
      filterId &&
      !factTable.filters.some((f) => f.id === filterId)
    ) {
      throw new Error(`Invalid ${filterType} filter id: ${filterId}`);
    }
  }
}

type WriteOptions = {
  // Set by removeAutoSlices: a metricAutoSlices-only write that maintains
  // derived state and is exempt from the API-managed channel guard.
  autoSliceCascade?: boolean;
};

export class FactMetricModel extends BaseClass<WriteOptions> {
  public override update(
    existing: FactMetricInterface,
    updates: UpdateProps<FactMetricInterface>,
    writeOptions?: WriteOptions,
    options?: { onWritten?: (doc: FactMetricInterface) => void },
  ) {
    return "customPrior" in updates
      ? this.updateIfUnchanged(existing, updates, writeOptions, options)
      : super.update(existing, updates, writeOptions, options);
  }

  protected canRead(doc: FactMetricInterface): boolean {
    return this.context.hasPermission("readData", doc.projects || []);
  }
  protected canCreate(doc: FactMetricInterface): boolean {
    return this.context.permissions.canCreateFactMetric(doc);
  }
  protected canUpdate(
    existing: FactMetricInterface,
    updates: UpdateProps<FactMetricInterface>,
  ): boolean {
    return this.context.permissions.canUpdateFactMetric(existing, updates);
  }
  protected canDelete(doc: FactMetricInterface): boolean {
    return this.context.permissions.canDeleteFactMetric(doc);
  }

  // Every fact metric in the org, ignoring the caller's read permissions. Only
  // for authoritative dependency scans (e.g. blocking deletion of a fact table
  // column a metric still references), where missing a metric in a project the
  // caller cannot read would let the delete through and leave that metric
  // generating SQL for a column that no longer exists. Never return these to
  // the caller.
  public async dangerousGetAllForDependencyScan(): Promise<
    FactMetricInterface[]
  > {
    return this._find({}, { bypassReadPermissionChecks: true });
  }

  // Ignores read permissions, so a dependency check can't miss a hidden metric
  public async dangerousHasAnyForDatasource(
    datasourceId: string,
  ): Promise<boolean> {
    const [metric] = await this._find(
      { datasource: datasourceId },
      { bypassReadPermissionChecks: true, limit: 1 },
    );
    return !!metric;
  }

  // Cascade from a fact-table column change. Authority is the fact-table write,
  // so this bypasses canUpdate; the guarded write plus re-read means a
  // concurrent edit to the metric is retried against, never clobbered.
  public async removeAutoSlices(
    metricId: string,
    removedColumns: string[],
  ): Promise<void> {
    const maxAttempts = 3;
    for (let attempt = 1; ; attempt++) {
      const [metric] = await this._find(
        { id: metricId },
        { bypassReadPermissionChecks: true },
      );
      if (!metric?.metricAutoSlices?.length) return;
      const metricAutoSlices = metric.metricAutoSlices.filter(
        (c) => !removedColumns.includes(c),
      );
      if (metricAutoSlices.length === metric.metricAutoSlices.length) return;
      try {
        await this.updateIfUnchanged(
          metric,
          { metricAutoSlices },
          { autoSliceCascade: true },
          { dangerouslyBypassCanUpdate: true },
        );
        return;
      } catch (e) {
        if (!(e instanceof CasConflictError) || attempt >= maxAttempts) {
          throw e;
        }
      }
    }
  }

  /**
   * Get all fact metrics with optional filters and DB-level sorting by id
   */
  public getAllSorted(options?: {
    datasourceId?: string;
    factTableId?: string;
    projectId?: string;
  }) {
    // Both the factTableId filter and projectFilterQuery use a top-level $or,
    // so combine them under $and to keep one from clobbering the other.
    const andClauses: FilterQuery<FactMetricInterface>[] = [];
    if (options?.factTableId) {
      andClauses.push({
        $or: [
          { "numerator.factTableId": options.factTableId },
          { "funnelSettings.steps.factTableId": options.factTableId },
          {
            "compoundSettings.components.factTableId": options.factTableId,
          },
        ],
      });
    }
    if (options?.projectId) {
      andClauses.push(projectFilterQuery(options.projectId));
    }

    const filter: FilterQuery<FactMetricInterface> = {
      ...(options?.datasourceId && { datasource: options.datasourceId }),
      ...(andClauses.length && { $and: andClauses }),
    };

    return this._find(filter, { sort: { id: 1 } });
  }

  /** Names for prompts: official first, then most recently updated; archived excluded. */
  public async getRecentNamesForPrompt({
    limit,
    datasourceId,
    readableProjects,
  }: {
    limit: number;
    datasourceId?: string;
    /** From `getProjectsWithPermission`; null means every project. */
    readableProjects: string[] | null;
  }): Promise<string[]> {
    const docs = await this._find(
      {
        archived: { $ne: true },
        ...(datasourceId ? { datasource: datasourceId } : {}),
        // Pre-filter in Mongo so the limit runs on the cursor.
        ...readableProjectsClause(readableProjects),
      },
      {
        // managedBy is "" when not official, so descending puts "admin"/"api" first.
        sort: { managedBy: -1, dateUpdated: -1 },
        limit,
        // Without this, _find loads every match and slices after its own
        // permission filter. canRead below stays the authority.
        bypassReadPermissionChecks: true,
      },
    );
    return docs.filter((m) => this.canRead(m)).map((m) => m.name);
  }

  public static upgradeFactMetricDoc(
    doc: LegacyFactMetricInterface,
  ): FactMetricInterface {
    const newDoc = { ...doc };

    // Retired risk thresholds: keep them out of responses and echoed updates.
    delete newDoc.winRisk;
    delete newDoc.loseRisk;

    if (doc.windowSettings === undefined) {
      newDoc.windowSettings = {
        type: doc.hasConversionWindow ? "conversion" : "",
        windowValue:
          doc.conversionWindowValue || DEFAULT_CONVERSION_WINDOW_HOURS,
        windowUnit: doc.conversionWindowUnit || "hours",
        delayValue: doc.conversionDelayHours || 0,
        delayUnit: "hours",
      };
    } else if (doc.windowSettings.delayValue === undefined) {
      newDoc.windowSettings = {
        ...doc.windowSettings,
        delayValue: doc.windowSettings.delayHours ?? 0,
        delayUnit: doc.windowSettings.delayUnit ?? "hours",
      };
      delete newDoc.windowSettings.delayHours;
    }

    if (doc.cappingSettings === undefined) {
      newDoc.cappingSettings = {
        type: doc.capping || "",
        value: doc.capValue || 0,
      };
    }

    if (doc.priorSettings === undefined) {
      newDoc.priorSettings = {
        override: false,
        proper: false,
        mean: 0,
        stddev: DEFAULT_PROPER_PRIOR_STDDEV,
      };
    }
    healPriorSettings(newDoc.priorSettings);

    if (newDoc.numerator) {
      newDoc.numerator = FactMetricModel.migrateColumnRef(newDoc.numerator);
    }

    // Fix Daily Participation metrics that have incorrect column values
    // These metrics require $$distinctDates to correctly generate COUNT(DISTINCT DATE(...))
    if (
      newDoc.metricType === "dailyParticipation" &&
      newDoc.numerator &&
      newDoc.numerator.column !== "$$distinctDates"
    ) {
      newDoc.numerator = {
        ...newDoc.numerator,
        column: "$$distinctDates",
        aggregation: undefined,
      };
    }

    // Clean up orphaned denominators that should not exist
    if (!denominatorRequiredByMetricType(newDoc.metricType)) {
      newDoc.denominator = null;
    }

    if (newDoc.denominator) {
      newDoc.denominator = FactMetricModel.migrateColumnRef(newDoc.denominator);
    }

    return newDoc as FactMetricInterface;
  }

  public static migrateColumnRef(columnRef: LegacyColumnRef): ColumnRef {
    const { filters, inlineFilters, ...newColumnRef } = columnRef;

    // The Mongo driver stores explicit `undefined` as null, which fails validation on later updates
    if ((newColumnRef.aggregation ?? null) === null) {
      delete newColumnRef.aggregation;
    }

    // A user filter needs both fields; a half-set pair (from the same null
    // storage) fails the "both or neither" check and blocks unrelated edits
    if (!newColumnRef.aggregateFilter || !newColumnRef.aggregateFilterColumn) {
      delete newColumnRef.aggregateFilter;
      delete newColumnRef.aggregateFilterColumn;
    }

    // If row filters are already defined, do nothing
    if (newColumnRef.rowFilters !== undefined) {
      return newColumnRef;
    }

    newColumnRef.rowFilters = [];

    if (filters) {
      for (const f of filters) {
        newColumnRef.rowFilters.push({
          operator: "saved_filter",
          values: [f],
        });
      }
    }

    if (inlineFilters) {
      for (const [column, values] of Object.entries(inlineFilters)) {
        const filteredValues = values.filter((v) => !!v);
        if (filteredValues.length === 0) continue;

        newColumnRef.rowFilters.push({
          operator: filteredValues.length > 1 ? "in" : "=",
          column,
          values: filteredValues,
        });
      }
    }

    return newColumnRef;
  }

  protected migrate(legacyDoc: unknown): FactMetricInterface {
    return FactMetricModel.upgradeFactMetricDoc(
      legacyDoc as LegacyFactMetricInterface,
    );
  }

  protected async beforeCreate(doc: FactMetricInterface) {
    if (doc.customPrior && !this.context.isApiRequest) {
      throw new Error("Publish fitted priors through the REST API.");
    }
    if (!doc.id.match(/^fact__[-a-zA-Z0-9_]+$/)) {
      throw new Error(
        "Fact metric ids MUST start with 'fact__' and contain only letters, numbers, underscores, and dashes",
      );
    }

    if (isExternallyManaged(doc.managedBy) && !this.context.isApiRequest) {
      throw new Error(
        externallyManagedError("create", "fact metric", doc.managedBy),
      );
    }

    if (
      doc.managedBy === "admin" &&
      !this.context.hasPremiumFeature("manage-official-resources")
    ) {
      throw new Error(
        "Your organization's plan does not support creating official fact metrics.",
      );
    }
  }

  protected async beforeUpdate(
    existing: FactMetricInterface,
    updates: UpdateProps<FactMetricInterface>,
    newDoc: FactMetricInterface,
    writeOptions?: WriteOptions,
  ) {
    if ("customPrior" in updates) {
      if (!this.context.isApiRequest)
        throw new Error("Publish fitted priors through the REST API.");
      const published = existing.customPrior?.versions ?? [];
      const incoming = newDoc.customPrior?.versions ?? [];
      const publishedDates = new Set(published.map((v) => v.effectiveFrom));
      const latestPublishedDate = [...publishedDates].sort().at(-1);
      const incomingVersions = new Map(
        incoming.map((v) => [v.effectiveFrom, v]),
      );
      const publishedVersionChanged = published.some(
        (v) => !isEqual(v, incomingVersions.get(v.effectiveFrom)),
      );
      const hasBackdatedVersion =
        latestPublishedDate !== undefined &&
        incoming.some(
          (v) =>
            !publishedDates.has(v.effectiveFrom) &&
            v.effectiveFrom <= latestPublishedDate,
        );
      if (publishedVersionChanged || hasBackdatedVersion) {
        throw new Error(
          "Published prior versions are immutable. Append a later fit or withdrawal.",
        );
      }
    }
    // A fact-table column cascade only maintains derived state, so that write
    // is exempt from the channel guard below. See removeAutoSlices.
    if (
      writeOptions?.autoSliceCascade &&
      Object.keys(updates).every((k) => k === "metricAutoSlices")
    ) {
      return;
    }
    // API-managed metrics are only editable through the API so their
    // definition can't drift from the caller's source of truth.
    if (isExternallyManaged(existing.managedBy) && !this.context.isApiRequest) {
      throw new Error(
        externallyManagedError("update", "fact metric", existing.managedBy),
      );
    }
  }

  protected async beforeDelete(existing: FactMetricInterface) {
    // Check the admin permission here?
    if (isExternallyManaged(existing.managedBy) && !this.context.isApiRequest) {
      throw new Error(
        externallyManagedError("delete", "fact metric", existing.managedBy),
      );
    }
  }

  protected async afterDelete(doc: FactMetricInterface) {
    await this.context.models.metricGroups.removeMetricFromAllGroups(doc.id);
  }

  // TODO: Once we migrate fact tables to new data model, we can use that instead
  private _factTableMap: Map<string, FactTableInterface> | null = null;
  private async getFactTableMap() {
    if (!this._factTableMap) {
      this._factTableMap = await getFactTableMap(this.context);
    }
    return this._factTableMap;
  }

  static async validateFactMetric(
    data: FactMetricInterface,
    previousData: FactMetricInterface | null,
    factTableMap: Map<string, FactTableInterface>,
    context: Context,
  ): Promise<void> {
    validateFactMetricCapping(data, previousData);

    if (data.metricType === "funnel" && !data.funnelSettings) {
      throw new Error("Funnel settings required for funnel metrics");
    }
    if (data.metricType === "compound" && !data.compoundSettings) {
      throw new Error("Compound settings required for compound metrics");
    }
    if (
      data.metricType !== "funnel" &&
      data.metricType !== "compound" &&
      !data.numerator
    ) {
      throw new Error("Numerator required for this metric type");
    }

    if (isFactFunnelMetric(data)) {
      if (!context.hasPremiumFeature("funnel-metrics")) {
        throw new Error("Funnel metrics are a premium feature");
      }
      await FactMetricModel.validateFunnelSettings(
        data,
        previousData,
        factTableMap,
        context,
      );
    } else if (isFactCompoundMetric(data)) {
      if (!context.hasPremiumFeature("compound-metrics")) {
        throw new Error("Compound metrics are a premium feature");
      }
      await FactMetricModel.validateCompoundSettings(
        data,
        previousData,
        factTableMap,
        context,
      );
    } else {
      await FactMetricModel.validateColumnRefs(
        data,
        previousData,
        factTableMap,
        context,
      );
    }

    if (data.metricType === "quantile") {
      if (!context.hasPremiumFeature("quantile-metrics")) {
        throw new Error("Quantile metrics are a premium feature");
      }

      if (!data.quantileSettings) {
        throw new Error("Must specify `quantileSettings` for quantile metrics");
      }
    }
    if (
      data.metricType === "retention" &&
      !context.hasPremiumFeature("retention-metrics") &&
      data.id !== "fact__demo-d7-purchase-retention" // Allows demo retention metric to be created without premium feature
    ) {
      throw new Error("Retention metrics are a premium feature");
    }
    if (data.minPercentChange >= data.maxPercentChange) {
      throw new Error(
        `maxPercentChange (${data.maxPercentChange}) must be greater than minPercentChange (${data.minPercentChange})`,
      );
    }

    validateReplaces(data);
  }

  protected async customValidation(
    data: FactMetricInterface,
    previousData?: FactMetricInterface,
  ): Promise<void> {
    await FactMetricModel.validateFactMetric(
      data,
      previousData ?? null,
      await this.getFactTableMap(),
      this.context,
    );
  }

  /**
   * Funnel metrics describe their events through ordered steps rather than a
   * numerator ColumnRef, so none of the column/aggregation rules apply.
   */
  private static async validateFunnelSettings(
    data: FunnelFactMetricInterface,
    existingMetric: FactMetricInterface | null,
    factTableMap: Map<string, FactTableInterface>,
    context: Context,
  ): Promise<void> {
    const { steps, ordering, sessionBased } = data.funnelSettings;

    // Funnel-definition rules live in shared/funnels so the Product Analytics
    // builder can surface the same reasons before offering a save. Only the
    // metric-shape rules and async SQL validation below are model-specific.
    const [violation] = getFunnelRuleViolations({
      steps,
      ordering,
      sessionBased,
      datasourceId: data.datasource,
      getFactTable: (id) => factTableMap.get(id),
    });
    if (violation) {
      throw new Error(violation.message);
    }

    if (data.numerator) {
      throw new Error("Numerator not allowed for funnel metrics");
    }
    if (data.denominator) {
      throw new Error("Denominator not allowed for funnel metrics");
    }
    if (data.quantileSettings) {
      throw new Error("Quantile settings are not supported for funnel metrics");
    }
    if (data.compoundSettings) {
      throw new Error("compoundSettings is only allowed for compound metrics");
    }

    await FactMetricModel.validateEventRefs({
      data,
      existingMetric,
      refs: steps,
      previousRefs:
        existingMetric && isFactFunnelMetric(existingMetric)
          ? existingMetric.funnelSettings.steps
          : null,
      factTableMap,
      context,
      messages: {
        missingFactTable: "Could not find funnel fact table",
        invalidAutoSlices: (columns) =>
          `Invalid funnel Auto Slice columns: ${columns}. Configure matching Auto Slice columns on every step's Fact Table.`,
        rowFilterSqlPrefix: "Invalid funnel step row filter SQL: ",
      },
    });
  }

  /**
   * Compound metrics describe their events through unordered components
   * rather than a numerator ColumnRef, so none of the column/aggregation rules
   * apply.
   */
  private static async validateCompoundSettings(
    data: CompoundFactMetricInterface,
    existingMetric: FactMetricInterface | null,
    factTableMap: Map<string, FactTableInterface>,
    context: Context,
  ): Promise<void> {
    const { components } = data.compoundSettings;

    components.forEach((component, i) => {
      if (components.slice(0, i).some((prev) => isEqual(prev, component))) {
        throw new Error("Compound metric components must be unique");
      }
    });
    const factTableIds = new Set(components.map((c) => c.factTableId));
    if (factTableIds.size > MAX_COMPOUND_FACT_TABLES) {
      throw new Error(
        `Compound metrics must have ${MAX_COMPOUND_FACT_TABLES} or fewer distinct Fact Tables`,
      );
    }
    for (const id of factTableIds) {
      const factTable = factTableMap.get(id);
      if (factTable && factTable.datasource !== data.datasource) {
        throw new Error(
          "Every component's Fact Table must belong to the metric's Data Source",
        );
      }
    }

    if (data.numerator) {
      throw new Error("Numerator not allowed for compound metrics");
    }
    if (data.denominator) {
      throw new Error("Denominator not allowed for compound metrics");
    }
    if (data.quantileSettings) {
      throw new Error(
        "Quantile settings are not supported for compound metrics",
      );
    }
    if (data.funnelSettings) {
      throw new Error("funnelSettings is only allowed for funnel metrics");
    }

    await FactMetricModel.validateEventRefs({
      data,
      existingMetric,
      refs: components,
      previousRefs:
        existingMetric && isFactCompoundMetric(existingMetric)
          ? existingMetric.compoundSettings.components
          : null,
      factTableMap,
      context,
      messages: {
        missingFactTable: "Could not find compound metric component Fact Table",
        invalidAutoSlices: (columns) =>
          `Invalid Auto Slice columns: ${columns}. Configure matching Auto Slice columns on every component's Fact Table.`,
        rowFilterSqlPrefix: "Invalid component row filter SQL: ",
      },
    });
  }

  /**
   * Rules shared by funnel steps and compound components: each ref reads from
   * its own fact table and narrows it with row filters only.
   */
  private static async validateEventRefs({
    data,
    existingMetric,
    refs,
    previousRefs,
    factTableMap,
    context,
    messages,
  }: {
    data: FactMetricInterface;
    existingMetric: FactMetricInterface | null;
    refs: { factTableId: string; rowFilters: RowFilter[] }[];
    previousRefs: { factTableId: string; rowFilters: RowFilter[] }[] | null;
    factTableMap: Map<string, FactTableInterface>;
    context: Context;
    messages: {
      missingFactTable: string;
      invalidAutoSlices: (columns: string) => string;
      rowFilterSqlPrefix: string;
    };
  }): Promise<void> {
    // Refs can each read from a different fact table, so everything below is
    // validated against the ref's own table.
    const refFactTables = refs.map((ref) => {
      const factTable = factTableMap.get(ref.factTableId);
      if (!factTable) {
        throw new Error(messages.missingFactTable);
      }
      return factTable;
    });

    // Only reject columns this write adds, the same way row filters are
    // validated against the previous version below. A fact table change can
    // invalidate a column that was fine when it was saved, and rejecting that
    // here would block every later write to the metric, a rename included.
    // Readers intersect against the fact tables anyway, so a stale column
    // simply produces no slices until the cascade or the next edit drops it.
    // Changing which tables the metric reads from re-opens every column.
    const validateAllAutoSliceColumns =
      !previousRefs ||
      previousRefs.length !== refs.length ||
      refs.some((ref, i) => ref.factTableId !== previousRefs[i].factTableId);
    const previousAutoSliceColumns = new Set(existingMetric?.metricAutoSlices);
    const newAutoSliceColumns = (data.metricAutoSlices ?? []).filter(
      (column) =>
        validateAllAutoSliceColumns || !previousAutoSliceColumns.has(column),
    );
    if (newAutoSliceColumns.length) {
      const compatibleAutoSliceColumns = new Set(
        getCompatibleFunnelAutoSliceColumns({
          steps: refs,
          getFactTable: (id) => factTableMap.get(id),
        }).map(({ column }) => column.column),
      );
      const invalidAutoSliceColumns = newAutoSliceColumns.filter(
        (column) => !compatibleAutoSliceColumns.has(column),
      );
      if (invalidAutoSliceColumns.length) {
        throw new Error(
          messages.invalidAutoSlices(invalidAutoSliceColumns.join(", ")),
        );
      }
    }

    refs.forEach((ref, i) => {
      validateSavedFilterIds({
        columnRef: {
          factTableId: ref.factTableId,
          column: "",
          rowFilters: ref.rowFilters,
        },
        factTable: refFactTables[i],
        filterType: "numerator",
      });
    });

    // One validation query per fact table rather than per ref, since each
    // query round-trips to the warehouse.
    const rowFiltersByFactTable = new Map<
      string,
      { factTable: FactTableInterface; rowFilters: RowFilter[] }
    >();
    refs.forEach((ref, index) => {
      const rowFilters = getNetNewSqlExprRowFilters({
        rowFilters: ref.rowFilters,
        previousRowFilters: previousRefs?.[index]?.rowFilters,
        validateAll: previousRefs?.[index]?.factTableId !== ref.factTableId,
      });
      if (!rowFilters.length) return;
      const existing = rowFiltersByFactTable.get(ref.factTableId);
      if (existing) {
        existing.rowFilters.push(...rowFilters);
      } else {
        rowFiltersByFactTable.set(ref.factTableId, {
          factTable: refFactTables[index],
          rowFilters: [...rowFilters],
        });
      }
    });
    if (!rowFiltersByFactTable.size) return;

    const datasource = await getDataSourceById(context, data.datasource);
    if (!datasource) {
      throw new Error("Could not find datasource");
    }
    const integration = getSourceIntegrationObject(context, datasource, true);

    for (const { factTable, rowFilters } of rowFiltersByFactTable.values()) {
      await validateFactMetricRowFilterSql({
        integration,
        factTable,
        rowFilters,
        errorPrefix: messages.rowFilterSqlPrefix,
      });
    }
  }

  private static async validateColumnRefs(
    data: StandardFactMetricInterface,
    existingMetric: FactMetricInterface | null,
    factTableMap: Map<string, FactTableInterface>,
    context: Context,
  ): Promise<void> {
    if (data.funnelSettings) {
      throw new Error("funnelSettings is only allowed for funnel metrics");
    }
    if (data.compoundSettings) {
      throw new Error("compoundSettings is only allowed for compound metrics");
    }

    const numeratorFactTable = factTableMap.get(data.numerator.factTableId);
    if (!numeratorFactTable) {
      throw new Error("Could not find numerator fact table");
    }
    if (numeratorFactTable.datasource !== data.datasource) {
      throw new Error(
        "Numerator Fact Table must belong to the metric's Data Source",
      );
    }

    validateSavedFilterIds({
      columnRef: data.numerator,
      factTable: numeratorFactTable,
      filterType: "numerator",
    });

    // Validate aggregation/datatype constraints (runs for every code path
    // that hits BaseModel — internal UI controllers, external API,
    // bulk import, etc.)
    validateAggregationSpecification({
      errorPrefix: "Numerator misspecified. ",
      column: data.numerator,
      factTable: numeratorFactTable,
      metricType: data.metricType,
      quantileType: data.quantileSettings?.type,
      quantileIgnoreZeros: data.quantileSettings?.ignoreZeros,
      quantileEventCountColumn: data.quantileSettings?.quantileEventCountColumn,
    });

    // validate column
    const metricSupportsDistinctDates =
      data.metricType === "mean" ||
      data.metricType === "ratio" ||
      data.metricType === "dailyParticipation" ||
      (data.metricType === "quantile" &&
        data.quantileSettings?.type === "unit");
    if (data.numerator.column === "$$distinctDates") {
      if (!metricSupportsDistinctDates) {
        throw new Error(
          "$$distinctDates is only supported for mean, ratio, daily participation, and quantile metrics",
        );
      }
    }

    // validate user filter
    if (
      data.numerator.aggregateFilterColumn ||
      data.numerator.aggregateFilter
    ) {
      validateUserFilter({
        metricType: data.metricType,
        numerator: data.numerator,
        factTable: numeratorFactTable,
      });
    }

    let denominatorFactTable: FactTableInterface | null = null;
    if (data.metricType === "ratio") {
      if (!data.denominator) {
        throw new Error("Denominator required for ratio metric");
      }
      denominatorFactTable =
        data.denominator.factTableId === data.numerator.factTableId
          ? numeratorFactTable
          : factTableMap.get(data.denominator.factTableId) || null;

      if (!denominatorFactTable) {
        throw new Error("Could not find denominator fact table");
      }
      if (denominatorFactTable.datasource !== numeratorFactTable.datasource) {
        throw new Error(
          "Numerator and denominator must be in the same datasource",
        );
      }

      validateSavedFilterIds({
        columnRef: data.denominator,
        factTable: denominatorFactTable,
        filterType: "denominator",
      });

      validateAggregationSpecification({
        errorPrefix: "Denominator misspecified. ",
        column: data.denominator,
        factTable: denominatorFactTable,
        metricType: data.metricType,
        quantileType: data.quantileSettings?.type,
        quantileIgnoreZeros: data.quantileSettings?.ignoreZeros,
        // Override is numerator-only; never relevant for denominators.
        quantileEventCountColumn: undefined,
      });
    } else if (data.denominator?.factTableId) {
      throw new Error("Denominator not allowed for non-ratio metric");
    }

    const numeratorSqlExprFiltersToValidate = getNetNewSqlExprRowFilters({
      rowFilters: data.numerator.rowFilters,
      previousRowFilters: existingMetric?.numerator?.rowFilters,
      validateAll:
        !existingMetric ||
        existingMetric.numerator?.factTableId !== data.numerator.factTableId,
    });

    const denominatorSqlExprFiltersToValidate =
      denominatorFactTable && data.denominator
        ? getNetNewSqlExprRowFilters({
            rowFilters: data.denominator.rowFilters,
            previousRowFilters: existingMetric?.denominator?.rowFilters,
            validateAll:
              !existingMetric ||
              existingMetric.denominator?.factTableId !==
                data.denominator.factTableId,
          })
        : [];

    if (
      numeratorSqlExprFiltersToValidate.length ||
      denominatorSqlExprFiltersToValidate.length
    ) {
      const datasource = await getDataSourceById(context, data.datasource);
      if (!datasource) {
        throw new Error("Could not find datasource");
      }
      const integration = getSourceIntegrationObject(context, datasource, true);

      await validateFactMetricRowFilterSql({
        integration,
        factTable: numeratorFactTable,
        rowFilters: numeratorSqlExprFiltersToValidate,
        errorPrefix: "Invalid numerator row filter SQL: ",
      });

      if (denominatorFactTable && data.denominator) {
        await validateFactMetricRowFilterSql({
          integration,
          factTable: denominatorFactTable,
          rowFilters: denominatorSqlExprFiltersToValidate,
          errorPrefix: "Invalid denominator row filter SQL: ",
        });
      }
    }
  }

  public async projectHasFactMetrics(projectId: string): Promise<boolean> {
    const factMetrics = await this._find({
      projects: [projectId],
    });
    return factMetrics.length > 0;
  }

  public async deleteAllFactMetricsForAProject(projectId: string) {
    const factMetrics = await this._find({
      projects: [projectId],
    });
    await promiseAllChunks(
      factMetrics.map(
        (factMetric) => async () => await this.delete(factMetric),
      ),
      5,
    );
  }

  public static addLegacyFiltersToColumnRef(
    columnRef: ColumnRef,
  ): LegacyColumnRef {
    const newColumnRef: LegacyColumnRef = {
      ...columnRef,
      filters: [],
      inlineFilters: {},
    };

    newColumnRef.rowFilters?.forEach((rf) => {
      if (rf.operator === "saved_filter") {
        newColumnRef.filters?.push(rf.values?.[0] || "");
      } else if (rf.operator === "=" || rf.operator === "in") {
        newColumnRef.inlineFilters = newColumnRef.inlineFilters || {};
        newColumnRef.inlineFilters[rf.column || ""] = rf.values || [];
      } else if (rf.operator === "is_true" || rf.operator === "is_false") {
        newColumnRef.inlineFilters = newColumnRef.inlineFilters || {};
        newColumnRef.inlineFilters[rf.column || ""] = [
          rf.operator === "is_true" ? "true" : "false",
        ];
      }
    });

    return newColumnRef;
  }

  public toApiInterface(factMetric: FactMetricInterface): ApiFactMetric {
    const {
      quantileSettings,
      funnelSettings,
      compoundSettings,
      cappingSettings,
      lowerCappingSettings,
      windowSettings,
      regressionAdjustmentDays,
      regressionAdjustmentEnabled,
      regressionAdjustmentOverride,
      dateCreated,
      dateUpdated,
      numerator,
      denominator,
      metricType,
      targetMDE,
      ...otherFields
    } = omit(factMetric, ["organization"]);

    return {
      ...otherFields,
      riskThresholdDanger: DEFAULT_LOSE_RISK_THRESHOLD,
      riskThresholdSuccess: DEFAULT_WIN_RISK_THRESHOLD,
      targetMDE: targetMDE || DEFAULT_TARGET_MDE,
      metricType: metricType,
      quantileSettings: quantileSettings || undefined,
      funnelSettings: funnelSettings || undefined,
      compoundSettings: compoundSettings || undefined,
      cappingSettings: {
        ...cappingSettings,
        type: cappingSettings.type || "none",
        ignoreZeros: cappingSettings.ignoreZeros ?? undefined,
      },
      lowerCappingSettings: lowerCappingSettings
        ? {
            type: lowerCappingSettings.type || "none",
            value: lowerCappingSettings.value,
            ignoreZeros: lowerCappingSettings.ignoreZeros ?? undefined,
          }
        : null,
      windowSettings: {
        ...windowSettings,
        type: windowSettings.type || "none",
      },
      managedBy: factMetric.managedBy || "",
      numerator: numerator
        ? FactMetricModel.addLegacyFiltersToColumnRef(numerator)
        : undefined,
      denominator: denominator
        ? FactMetricModel.addLegacyFiltersToColumnRef(denominator)
        : undefined,
      regressionAdjustmentSettings: {
        override: regressionAdjustmentOverride || false,
        ...(regressionAdjustmentOverride
          ? {
              enabled: regressionAdjustmentEnabled || false,
            }
          : null),
        ...(regressionAdjustmentOverride && regressionAdjustmentEnabled
          ? {
              days: regressionAdjustmentDays || 0,
            }
          : null),
      },
      dateCreated: dateCreated?.toISOString() || "",
      dateUpdated: dateUpdated?.toISOString() || "",
    };
  }
}
