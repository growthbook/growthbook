import type { FactTablePopulationStep } from "shared/validators";
import type { FactTableInterface } from "shared/types/fact-table";
import { columnOnlyRowFilterOperators } from "../validators/fact-table";
import { getSelectedColumnDatatype } from "../experiments/experiments";
import { parseAggregateFilter } from "../aggregate-filters";
import type {
  PopulationRuleDatasource,
  PopulationStepRules,
  ResolvedStepResult,
} from "./step-rules";

/** Distinct fact tables a population's steps may read from. */
export const MAX_POPULATION_FACT_TABLES = 5;

export type PopulationRuleFactTable = Pick<
  FactTableInterface,
  "id" | "datasource" | "userIdTypes" | "columns" | "filters"
>;

/** A Fact Table step with its table. Null when that doesn't exist or the caller can't read it. */
export type FactTableStepWithSource<
  FT extends PopulationRuleFactTable = PopulationRuleFactTable,
> = { type: "factTable"; step: FactTablePopulationStep; factTable: FT | null };

/** A Fact Table step that passed its rules, with the table its query reads. */
export type ResolvedFactTableStep<
  FT extends PopulationRuleFactTable = PopulationRuleFactTable,
> = { type: "factTable"; step: FactTablePopulationStep; factTable: FT };

export function attachFactTable<FT extends PopulationRuleFactTable>(
  step: FactTablePopulationStep,
  getFactTable: (factTableId: string) => FT | null,
): FactTableStepWithSource<FT> {
  return {
    type: "factTable",
    step,
    factTable: getFactTable(step.source.factTableId),
  };
}

export function getFactTableIds(steps: FactTablePopulationStep[]): string[] {
  return [...new Set(steps.map((step) => step.source.factTableId))];
}

/** A Fact Table step and its place among its Population's steps, which messages name. */
export type FactTableStepInPopulation = FactTableStepWithSource & {
  stepNumber: number;
};

/** `stepCount` counts every step of the Population, whatever it reads. */
export function getFactTableStepsViolations(
  steps: FactTableStepInPopulation[],
  { userIdTypes, datasource }: PopulationStepRules,
  stepCount: number,
): string[] {
  return [
    ...getFactTableViolations(steps, datasource.id, userIdTypes),
    ...getRowFilterViolations(steps, stepCount),
    ...getAggregateFilterViolations(steps, stepCount),
  ];
}

/** The rules for a Population whose steps all read Fact Tables, as its editor builds. */
export function getFactTablePopulationRuleViolations(
  {
    userIdTypes,
    steps,
  }: { userIdTypes: string[]; steps: FactTablePopulationStep[] },
  {
    datasource,
    factTables,
  }: {
    datasource: PopulationRuleDatasource;
    factTables: PopulationRuleFactTable[];
  },
): string[] {
  const getFactTable = (id: string) =>
    factTables.find((factTable) => factTable.id === id) ?? null;
  return getFactTableStepsViolations(
    steps.map((step, i) => ({
      ...attachFactTable(step, getFactTable),
      stepNumber: i + 1,
    })),
    { userIdTypes, datasource },
    steps.length,
  );
}

export function resolveFactTableStep<FT extends PopulationRuleFactTable>(
  stepWithSource: FactTableStepWithSource<FT>,
  rules: PopulationStepRules,
): ResolvedStepResult<ResolvedFactTableStep<FT>> {
  const { step, factTable } = stepWithSource;
  const violations = getFactTableStepsViolations(
    [{ ...stepWithSource, stepNumber: 1 }],
    rules,
    1,
  );
  if (violations.length || !factTable) return { ok: false, violations };
  return { ok: true, resolved: { type: "factTable", step, factTable } };
}

// Unlike fact metrics, a filter with no comparisons (such as ",") is invalid:
// it would silently drop the step's threshold.
function isValidAggregateFilter(aggregateFilter: string): boolean {
  const { conditions, invalid } = parseAggregateFilter(aggregateFilter);
  return conditions.length > 0 && !invalid.length;
}

// Names the steps a violation is about. With a single step the label adds
// nothing, and the editor never mentions steps.
function stepLabel(stepNumbers: number[], stepCount: number): string {
  return stepCount > 1 ? ` (step ${stepNumbers.join(", ")})` : "";
}

function getFactTableViolations(
  steps: FactTableStepInPopulation[],
  datasource: string,
  userIdTypes: string[],
): string[] {
  const violations: string[] = [];

  // Each table is checked once, however many steps read it.
  const factTablesById = new Map<string, PopulationRuleFactTable | null>();
  for (const { step, factTable } of steps) {
    factTablesById.set(step.source.factTableId, factTable);
  }
  if (factTablesById.size > MAX_POPULATION_FACT_TABLES) {
    violations.push(
      `Populations can read from at most ${MAX_POPULATION_FACT_TABLES} distinct fact tables (this one reads from ${factTablesById.size}).`,
    );
  }

  for (const [factTableId, factTable] of factTablesById) {
    if (!factTable) {
      violations.push(`Fact table ${factTableId} not found.`);
      continue;
    }
    if (factTable.datasource !== datasource) {
      violations.push(
        `Fact table ${factTableId} is not in Data Source ${datasource}.`,
      );
      continue;
    }
    const missing = userIdTypes.filter(
      (t) => !factTable.userIdTypes.includes(t),
    );
    if (missing.length) {
      violations.push(
        `Fact table ${factTableId} does not support identifier types: ${missing.join(", ")}.`,
      );
    }
  }

  return violations;
}

function getRowFilterViolations(
  steps: FactTableStepInPopulation[],
  stepCount: number,
): string[] {
  const violations: string[] = [];

  steps.forEach(({ step, factTable, stepNumber }) => {
    const label = stepLabel([stepNumber], stepCount);

    step.rowFilters.forEach((filter, j) => {
      const violation = getRowFilterViolation(filter, factTable ?? undefined);
      if (violation) {
        violations.push(`Row filter ${j + 1} ${violation}${label}.`);
      }
    });
  });

  return violations;
}

/**
 * Why a row filter can't be saved, or null when it can. Each of these would be
 * dropped from the SQL, silently widening the population, or is an input the
 * editor treats as untouched. The editor uses it to block the same filters the
 * server rejects.
 */
export function getRowFilterViolation(
  filter: FactTablePopulationStep["rowFilters"][number],
  factTable: PopulationRuleFactTable | undefined,
): string | null {
  const values = filter.values ?? [];

  // getRowFilterSQL reads only the first value of these two.
  if (filter.operator === "sql_expr") {
    return values[0]?.trim() ? null : "has no SQL expression";
  }
  if (filter.operator === "saved_filter") {
    const id = values[0];
    if (!id?.trim()) return "has no saved filter";
    // A missing fact table is already its own violation.
    if (factTable && !factTable.filters.some((f) => f.id === id)) {
      return `uses saved filter ${id}, which isn't on Fact Table ${factTable.id}`;
    }
    return null;
  }

  if (!filter.column) return "needs a column";
  if (
    (columnOnlyRowFilterOperators as readonly string[]).includes(
      filter.operator,
    )
  ) {
    return null;
  }

  // An empty value is what an untouched input holds. getRowFilterSQL also
  // ignores blank bounds on a range, which reads only its first two values,
  // and blank values on a date column.
  if (filter.operator === "between" || filter.operator === "not_between") {
    return values.slice(0, 2).some((v) => v.trim() !== "")
      ? null
      : "needs a value";
  }
  const isDate =
    !!factTable &&
    getSelectedColumnDatatype({ factTable, column: filter.column }) === "date";
  return values.some((v) => (isDate ? v.trim() : v) !== "")
    ? null
    : "needs a value";
}

function getAggregateFilterViolations(
  steps: FactTableStepInPopulation[],
  stepCount: number,
): string[] {
  const violations: string[] = [];

  const halfAggregateSteps = steps
    .filter(
      ({ step }) => !!step.aggregateFilter !== !!step.aggregateFilterColumn,
    )
    .map(({ stepNumber }) => stepNumber);
  if (halfAggregateSteps.length) {
    violations.push(
      `Must specify both "aggregateFilter" and "aggregateFilterColumn" or neither${stepLabel(halfAggregateSteps, stepCount)}.`,
    );
  }

  steps.forEach(({ step, factTable, stepNumber }) => {
    const { aggregateFilter, aggregateFilterColumn } = step;
    if (!aggregateFilter || !aggregateFilterColumn) return;
    const label = stepLabel([stepNumber], stepCount);

    if (!isValidAggregateFilter(aggregateFilter)) {
      violations.push(
        `Invalid aggregate filter "${aggregateFilter}"${label}. Use comparisons such as ">=3" or ">=3,<10".`,
      );
    }

    if (!factTable || aggregateFilterColumn === "$$count") return;
    const columnType = getSelectedColumnDatatype({
      factTable,
      column: aggregateFilterColumn,
      excludeDeleted: true,
    });
    if (columnType !== "number") {
      violations.push(
        `Aggregate filter column '${aggregateFilterColumn}' must be a numeric column or "$$count"${label}.`,
      );
    }
  });

  return violations;
}
