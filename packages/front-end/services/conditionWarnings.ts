import isEqual from "lodash/isEqual";
import isPlainObject from "lodash/isPlainObject";
import { FeaturePrerequisite, SavedGroupTargeting } from "shared/types/feature";
import {
  Atom,
  atomImplies,
  atomMatchesValue,
  parseAttrConstraint,
  provablyDisjoint,
} from "@/services/rule-conflicts";
import {
  AttributeData,
  Condition,
  condToJson,
  jsonToConds,
  serializeOperator,
} from "@/services/features";

export type ConditionWarning = { otherIndex: number } & (
  | { type: "conflict" | "redundant" }
  // Some listed values can never match, though the rows can match together.
  | { type: "partial"; unmatchable: string[] }
);

const MISSING = 1;
const EMPTY_LIST = 2;
const HAS_VALUE = 4;

const PRESENCE_OPERATORS: Record<string, number> = {
  $notExists: MISSING,
  $exists: EMPTY_LIST | HAS_VALUE,
  $empty: EMPTY_LIST,
  $notEmpty: HAS_VALUE,
};

// The SDK passes these when the attribute is missing or an empty list.
const NEGATIVE_OPERATORS = new Set([
  "$ne",
  "$nin",
  "$nini",
  "$vne",
  "$notRegex",
  "$notRegexi",
  "$notIncludes",
]);

const VALUELESS_OPERATORS = new Set([
  ...Object.keys(PRESENCE_OPERATORS),
  "$true",
  "$false",
]);

const OPPOSITES: Record<string, string> = {
  $regex: "$notRegex",
  $notRegex: "$regex",
  $regexi: "$notRegexi",
  $notRegexi: "$regexi",
  $inGroup: "$notInGroup",
  $notInGroup: "$inGroup",
  $veq: "$vne",
  $vne: "$veq",
};

const LIST_OPERATOR_ALIASES: Record<string, string> = {
  $includes: "$eq",
  $notIncludes: "$ne",
};

const RANGE_KEYS = ["$gt", "$gte", "$lt", "$lte"];

type Row = Condition & {
  index: number;
  array: boolean;
  atom: Atom | null;
  // Some SDKs compare numeric strings as numbers, so a string range has to
  // hold in both orders.
  numericAtom: Atom | null;
  // What a "version is not" row rules out.
  excludedAtom: Atom | null;
  matchableStates: number;
};

function toAtoms(
  { operator, value }: Condition,
  { datatype }: AttributeData,
): Pick<Row, "atom" | "numericAtom" | "excludedAtom"> {
  const [key, operand] = serializeOperator(
    LIST_OPERATOR_ALIASES[operator] ?? operator,
    value,
    datatype,
  );
  const none = { atom: null, numericAtom: null, excludedAtom: null };
  if (key === "$veq" || key === "$vne") {
    const version = parseAttrConstraint({ $vgte: operand, $vlte: operand });
    return key === "$veq"
      ? { ...none, atom: version }
      : { ...none, excludedAtom: version };
  }
  const parsed = parseAttrConstraint({ [key]: operand });
  if (!RANGE_KEYS.includes(key) || datatype === "number") {
    return { ...none, atom: parsed };
  }
  const isLowerBound = key === "$gt" || key === "$gte";
  const inclusive = key === "$gte" || key === "$lte";
  return {
    atom: {
      op: "str",
      lo: isLowerBound ? value : null,
      loInc: isLowerBound && inclusive,
      hi: isLowerBound ? null : value,
      hiInc: !isLowerBound && inclusive,
    },
    numericAtom: parsed,
    excludedAtom: null,
  };
}

const isRange = (atom: Atom) => atom.op !== "in" && atom.op !== "notIn";
const ignoresCase = (atom: Atom) =>
  (atom.op === "in" || atom.op === "notIn") && !!atom.insensitive;
// Other casings of a case-insensitive value fall elsewhere in a range.
const comparable = (a: Atom, b: Atom) =>
  !(ignoresCase(a) && isRange(b)) && !(ignoresCase(b) && isRange(a));

function everyOrder(
  a: Row,
  b: Row,
  holds: (a: Atom, b: Atom) => boolean,
): boolean {
  if (!a.atom || !b.atom || !comparable(a.atom, b.atom)) return false;
  if (!holds(a.atom, b.atom)) return false;
  if (!a.numericAtom && !b.numericAtom) return true;
  return holds(a.numericAtom ?? a.atom, b.numericAtom ?? b.atom);
}

function getMatchableStates(operator: string): number {
  if (operator in PRESENCE_OPERATORS) return PRESENCE_OPERATORS[operator];
  if (NEGATIVE_OPERATORS.has(operator) || operator === "$notInGroup") {
    return MISSING | EMPTY_LIST | HAS_VALUE;
  }
  return HAS_VALUE;
}

// Everything `row` matches is something `excluder` rules out.
function fullyExcluded(row: Row, excluder: Row): boolean {
  return (
    !!row.atom &&
    !!excluder.excludedAtom &&
    comparable(row.atom, excluder.excludedAtom) &&
    atomImplies(row.atom, excluder.excludedAtom)
  );
}

function conflicts(a: Row, b: Row): boolean {
  if (!(a.matchableStates & b.matchableStates)) return true;
  if (OPPOSITES[a.operator] === b.operator && a.value === b.value) return true;
  if (fullyExcluded(a, b) || fullyExcluded(b, a)) return true;
  // A list can include a value from each of two rows.
  if (a.array && a.atom?.op === b.atom?.op) return false;
  return everyOrder(a, b, provablyDisjoint);
}

function implies(a: Row, b: Row): boolean {
  if (a.operator === b.operator && a.value === b.value) return true;
  if (b.operator in PRESENCE_OPERATORS) {
    return !(a.matchableStates & ~b.matchableStates);
  }
  if (NEGATIVE_OPERATORS.has(b.operator) && !(a.matchableStates & HAS_VALUE)) {
    return true;
  }
  if (b.excludedAtom) {
    return (
      !!a.atom &&
      comparable(a.atom, b.excludedAtom) &&
      provablyDisjoint(a.atom, b.excludedAtom)
    );
  }
  if (a.excludedAtom && b.atom?.op === "notIn" && !b.atom.insensitive) {
    const excluded = a.excludedAtom;
    return [...b.atom.values].every((v) => atomMatchesValue(excluded, v));
  }
  // A list including one value can still include any other.
  if (a.array && a.atom?.op !== b.atom?.op) return false;
  return everyOrder(a, b, atomImplies);
}

function unmatchableValues(list: Row, other: Row): string[] {
  const { atom, numericAtom, excludedAtom } = other;
  if (list.atom?.op !== "in") return [];
  if (excludedAtom) {
    return list.atom.insensitive
      ? []
      : [...list.atom.values].filter((value) =>
          atomMatchesValue(excludedAtom, value),
        );
  }
  if (!atom) return [];
  // A list can hold a listed value alongside one the other row wants.
  if (list.array && atom.op !== "notIn") return [];
  const otherIgnoresCase =
    (atom.op === "in" || atom.op === "notIn") && atom.insensitive;
  if (list.atom.insensitive && !otherIgnoresCase) return [];
  return [...list.atom.values].filter(
    (value) =>
      !atomMatchesValue(atom, value) &&
      !(numericAtom && atomMatchesValue(numericAtom, value)),
  );
}

// Keyed by the row's index in `conds`. Rows it can't reason about get no warning.
export function getConditionWarnings(
  conds: Condition[],
  attributes: Map<string, AttributeData>,
): Map<number, ConditionWarning> {
  const rows: Row[] = conds.flatMap((cond, index) => {
    const attribute = attributes.get(cond.field);
    if (!attribute) return [];
    const isUnfinished =
      !VALUELESS_OPERATORS.has(cond.operator) && !cond.value.trim();
    if (isUnfinished) return [];
    return [
      {
        ...cond,
        index,
        array: attribute.array,
        ...toAtoms(cond, attribute),
        matchableStates: getMatchableStates(cond.operator),
      },
    ];
  });

  const conflicting = new Map<number, ConditionWarning>();
  const redundant = new Map<number, ConditionWarning>();
  const partial = new Map<number, ConditionWarning>();
  const flag = (
    found: Map<number, ConditionWarning>,
    row: Row,
    warning: ConditionWarning,
  ) => {
    if (!found.has(row.index)) found.set(row.index, warning);
  };

  const ruledOut = new Map<Row, { values: Set<string>; by: Row[] }>();
  const ruleOut = (list: Row, by: Row, values: string[]) => {
    if (!values.length) return;
    const entry = ruledOut.get(list) ?? { values: new Set(), by: [] };
    values.forEach((value) => entry.values.add(value));
    entry.by.push(by);
    ruledOut.set(list, entry);
  };

  rows.forEach((later, position) => {
    for (const earlier of rows.slice(0, position)) {
      if (earlier.field !== later.field) continue;
      if (conflicts(earlier, later)) {
        flag(conflicting, later, {
          type: "conflict",
          otherIndex: earlier.index,
        });
      } else if (implies(earlier, later)) {
        flag(redundant, later, {
          type: "redundant",
          otherIndex: earlier.index,
        });
      } else if (implies(later, earlier)) {
        flag(redundant, earlier, {
          type: "redundant",
          otherIndex: later.index,
        });
      } else {
        const fromEarlier = unmatchableValues(earlier, later);
        const fromLater = unmatchableValues(later, earlier);
        ruleOut(earlier, later, fromEarlier);
        ruleOut(later, earlier, fromLater);
        const unmatchable = [...fromEarlier, ...fromLater];
        if (unmatchable.length) {
          flag(partial, later, {
            type: "partial",
            otherIndex: earlier.index,
            unmatchable,
          });
        }
      }
    }
  });

  // Several rows can rule out a list between them, one value each.
  for (const [list, { values, by }] of ruledOut) {
    if (list.atom?.op !== "in" || values.size < list.atom.values.size) continue;
    const last = [list, ...by].reduce((a, b) => (a.index > b.index ? a : b));
    flag(conflicting, last, {
      type: "conflict",
      otherIndex: (last === list ? by[0] : list).index,
    });
  }

  return new Map([
    ...partial,
    ...redundant,
    ...conflicting,
    ...getSavedGroupRowWarnings(conds),
  ]);
}

const SAVED_GROUP_ROW_MATCH: Record<string, SavedGroupTargeting["match"]> = {
  $savedGroups: "all",
  $notSavedGroups: "none",
};

function getSavedGroupRowWarnings(
  conds: Condition[],
): Map<number, ConditionWarning> {
  const rows = conds.flatMap(({ field, value }, index) => {
    const match = SAVED_GROUP_ROW_MATCH[field];
    const ids = value
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    // Excluding several groups in one row isn't the same as "none of".
    if (!match || (match === "none" && ids.length !== 1)) return [];
    return [{ index, match, ids }];
  });
  return new Map(
    [...getSavedGroupTargetingWarnings(rows)].map(([row, warning]) => [
      rows[row].index,
      { ...warning, otherIndex: rows[warning.otherIndex].index },
    ]),
  );
}

function isOperatorObject(value: unknown): value is Record<string, unknown> {
  return (
    isPlainObject(value) &&
    Object.keys(value as object).every((key) => key.startsWith("$"))
  );
}

function listOperands(group: unknown): string[] {
  if (!isPlainObject(group)) return [];
  const { $and, ...fields } = group as Record<string, unknown>;
  const own = Object.entries(fields).flatMap(([field, value]) =>
    isOperatorObject(value)
      ? Object.entries(value).map(([operator, operand]) =>
          JSON.stringify([field, operator, operand]),
        )
      : [JSON.stringify([field, "$eq", value])],
  );
  const nested = Array.isArray($and) ? $and.flatMap(listOperands) : [];
  return [...own, ...nested].sort();
}

function listOrBranches(condition: unknown): unknown[] {
  const or = isPlainObject(condition)
    ? (condition as Record<string, unknown>).$or
    : undefined;
  return Array.isArray(or) ? or : [condition];
}

// No rows when they would save with different operands, such as "1" for 1,
// since the SDK tells those apart.
export function getJsonConditionRows(
  json: string,
  attributes: Map<string, AttributeData>,
): Condition[][] {
  const groups = jsonToConds(json, attributes, { mustRoundTrip: false });
  if (!groups?.length) return [];
  const saved = condToJson(groups, attributes);
  const sameOperands = isEqual(
    listOrBranches(JSON.parse(json)).map(listOperands),
    listOrBranches(JSON.parse(saved)).map(listOperands),
  );
  return sameOperands ? groups : [];
}

// Keyed by the prerequisite's index. Prerequisites on one feature must all
// pass, so their conditions on its value are checked together.
export function getPrerequisiteWarnings(
  prerequisites: FeaturePrerequisite[],
  valueAttributes: Map<string, AttributeData>[],
): Map<number, ConditionWarning> {
  const attributes = new Map<string, AttributeData>();
  const rows: Condition[] = [];
  const owners: number[] = [];
  prerequisites.forEach(({ id, condition }, owner) => {
    const valueAttribute = valueAttributes[owner]?.get("value");
    if (!id || !valueAttribute) return;
    const andGroups = getJsonConditionRows(condition, valueAttributes[owner]);
    if (andGroups.length !== 1) return;
    attributes.set(id, valueAttribute);
    for (const cond of andGroups[0]) {
      rows.push({ ...cond, field: id });
      owners.push(owner);
    }
  });

  const warnings = new Map<number, ConditionWarning>();
  for (const [row, warning] of getConditionWarnings(rows, attributes)) {
    const owner = owners[row];
    if (warning.type === "conflict" || !warnings.has(owner)) {
      warnings.set(owner, {
        ...warning,
        otherIndex: owners[warning.otherIndex],
      });
    }
  }
  return warnings;
}

function savedGroupRowImplies(
  a: SavedGroupTargeting,
  b: SavedGroupTargeting,
): boolean {
  const within = (ids: string[], of: string[]) =>
    ids.every((id) => of.includes(id));
  if (a.match === "none" || b.match === "none") {
    return a.match === b.match && within(b.ids, a.ids);
  }
  // A lone "any of" group is required, the same as "all of".
  const requiresAll = (row: SavedGroupTargeting) =>
    row.match === "all" || row.ids.length === 1;
  if (requiresAll(b)) return requiresAll(a) && within(b.ids, a.ids);
  return requiresAll(a)
    ? a.ids.some((id) => b.ids.includes(id))
    : within(a.ids, b.ids);
}

// Keyed by the row's index. Rows are ANDed, and only the rows themselves are
// compared: who is in each group is never looked at.
export function getSavedGroupTargetingWarnings(
  savedGroups: SavedGroupTargeting[],
): Map<number, ConditionWarning> {
  const conflicting = new Map<number, ConditionWarning>();
  const redundant = new Map<number, ConditionWarning>();
  const partial = new Map<number, ConditionWarning>();

  savedGroups.forEach((row, index) => {
    if (!row.ids.length) return;

    savedGroups.slice(0, index).forEach((earlier, earlierIndex) => {
      if (!earlier.ids.length) return;
      if (savedGroupRowImplies(earlier, row)) {
        if (!redundant.has(index)) {
          redundant.set(index, { type: "redundant", otherIndex: earlierIndex });
        }
      } else if (savedGroupRowImplies(row, earlier)) {
        if (!redundant.has(earlierIndex)) {
          redundant.set(earlierIndex, { type: "redundant", otherIndex: index });
        }
      }
    });

    if (row.match === "none") return;
    const excluders = savedGroups.flatMap((other, otherIndex) =>
      other.match === "none" && other.ids.some((id) => row.ids.includes(id))
        ? [otherIndex]
        : [],
    );
    if (!excluders.length) return;
    const unmatchable = row.ids.filter((id) =>
      excluders.some((excluder) => savedGroups[excluder].ids.includes(id)),
    );
    const flagged = Math.max(index, ...excluders);
    const otherIndex = flagged === index ? excluders[0] : index;
    if (row.match === "all" || unmatchable.length === row.ids.length) {
      conflicting.set(flagged, { type: "conflict", otherIndex });
    } else if (!partial.has(flagged)) {
      partial.set(flagged, { type: "partial", otherIndex, unmatchable });
    }
  });

  return new Map([...partial, ...redundant, ...conflicting]);
}

// `subject` names the other row, such as "deviceId condition".
export function describeRowWarning(
  warning: ConditionWarning,
  index: number,
  subject: string,
  describeUnmatchable = (values: string[]) => values.join(", "),
): string {
  const other = `the ${subject} ${warning.otherIndex < index ? "above" : "below"}`;
  switch (warning.type) {
    case "conflict":
      return `Conflicts with ${other}, so no one can match both`;
    case "partial":
      return `Partly conflicts with ${other}, so ${describeUnmatchable(warning.unmatchable)} can never match`;
    case "redundant":
      return `Already covered by ${other}, so this one has no effect`;
  }
}

// For JSON, where there is no other row to point at.
export function describeJsonWarning(
  warning: ConditionWarning,
  subject: string,
): string {
  switch (warning.type) {
    case "conflict":
      return `No one can match the conflicting ${subject}s`;
    case "partial":
      return `Some ${subject}s partly conflict, so ${warning.unmatchable.join(", ")} can never match`;
    case "redundant":
      return `One ${subject} is already covered by another, so it has no effect`;
  }
}
