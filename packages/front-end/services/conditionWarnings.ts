import isEqual from "lodash/isEqual";
import isPlainObject from "lodash/isPlainObject";
import uniq from "lodash/uniq";
import { FeaturePrerequisite, SavedGroupTargeting } from "shared/types/feature";
import {
  Atom,
  atomIgnoresCase,
  atomImplies,
  atomMatchesValue,
  getOnlySharedValue,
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

export type ConditionWarning = { otherIndex: number } &
  // `furtherIndexes`: rows it also takes, beyond these two, to rule everyone out.
  (| { type: "conflict"; furtherIndexes?: number[] }
    | { type: "redundant" }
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
  // Some SDKs compare numeric strings as numbers, so string ranges need both.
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
// Other casings of a case-insensitive value fall elsewhere in a range.
const comparable = (a: Atom, b: Atom) =>
  !(atomIgnoresCase(a) && isRange(b)) && !(atomIgnoresCase(b) && isRange(a));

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

function flagOnce(
  found: Map<number, ConditionWarning>,
  index: number,
  warning: ConditionWarning,
) {
  if (!found.has(index)) found.set(index, warning);
}

function remapIndexes(
  warning: ConditionWarning,
  remap: (index: number) => number,
): ConditionWarning {
  const remapped = { ...warning, otherIndex: remap(warning.otherIndex) };
  if (remapped.type === "conflict" && remapped.furtherIndexes) {
    remapped.furtherIndexes = remapped.furtherIndexes.map(remap);
  }
  return remapped;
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
  if (list.atom.insensitive && !atomIgnoresCase(atom)) return [];
  return [...list.atom.values].filter(
    (value) =>
      !atomMatchesValue(atom, value) &&
      !(numericAtom && atomMatchesValue(numericAtom, value)),
  );
}

function toRows(
  conds: Condition[],
  attributes: Map<string, AttributeData>,
): Row[] {
  return conds.flatMap((cond, index) => {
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
}

// Keyed by the row's index in `conds`. Rows it can't reason about get no warning.
export function getConditionWarnings(
  conds: Condition[],
  attributes: Map<string, AttributeData>,
): Map<number, ConditionWarning> {
  const rows = toRows(conds, attributes);

  const conflicting = new Map<number, ConditionWarning>();
  const redundant = new Map<number, ConditionWarning>();
  const partial = new Map<number, ConditionWarning>();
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
        flagOnce(conflicting, later.index, {
          type: "conflict",
          otherIndex: earlier.index,
        });
      } else if (implies(earlier, later)) {
        flagOnce(redundant, later.index, {
          type: "redundant",
          otherIndex: earlier.index,
        });
      } else if (implies(later, earlier)) {
        flagOnce(redundant, earlier.index, {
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
          flagOnce(partial, later.index, {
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
    const other = last === list ? by[0] : list;
    flagOnce(conflicting, last.index, {
      type: "conflict",
      otherIndex: other.index,
      furtherIndexes: by
        .filter((row) => row !== last && row !== other)
        .map((row) => row.index),
    });
  }

  // Two bounds can leave a single value that a third row excludes.
  for (const [position, upper] of rows.entries()) {
    for (const lower of rows.slice(0, position)) {
      const only =
        lower.field === upper.field && lower.atom && upper.atom
          ? getOnlySharedValue(lower.atom, upper.atom)
          : null;
      if (only === null) continue;
      for (const excluder of rows) {
        // A version list excludes exact strings, not every spelling of one.
        const excludesIt = excluder.excludedAtom
          ? atomMatchesValue(excluder.excludedAtom, only)
          : lower.atom?.op === "num" &&
            excluder.atom?.op === "notIn" &&
            !atomMatchesValue(excluder.atom, only);
        if (excluder.field !== upper.field || !excludesIt) continue;
        const [last, other, further] = [lower, upper, excluder].sort(
          (a, b) => b.index - a.index,
        );
        flagOnce(conflicting, last.index, {
          type: "conflict",
          otherIndex: other.index,
          furtherIndexes: [further.index],
        });
      }
    }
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
      remapIndexes(warning, (other) => rows[other].index),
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

// The SDK tells "1" from 1, so no rows when saving would change an operand.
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

// Keyed by the prerequisite's index; one feature's prerequisites are ANDed.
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

  // A prerequisite has no effect only when another covers each of its rows.
  const analysed = toRows(rows, attributes);
  const coveredBy = new Map<number, number>();
  const findCoveringOwner = (row: Row, owner: number): number | null => {
    const covering = analysed.find((other) => {
      const otherOwner = owners[other.index];
      return (
        otherOwner !== owner &&
        !coveredBy.has(otherOwner) &&
        other.field === row.field &&
        implies(other, row)
      );
    });
    return covering ? owners[covering.index] : null;
  };
  for (let owner = prerequisites.length - 1; owner >= 0; owner--) {
    const own = analysed.filter((row) => owners[row.index] === owner);
    const coveringOwners = own.map((row) => findCoveringOwner(row, owner));
    const first = coveringOwners[0] ?? null;
    const isWhollyAnalysed =
      own.length === owners.filter((rowOwner) => rowOwner === owner).length;
    if (first !== null && isWhollyAnalysed && !coveringOwners.includes(null)) {
      coveredBy.set(owner, first);
    }
  }

  const warnings = new Map<number, ConditionWarning>();
  for (const [row, rowWarning] of getConditionWarnings(rows, attributes)) {
    const owner = owners[row];
    const warning = remapIndexes(rowWarning, (other) => owners[other]);
    if (warning.type === "conflict" && warning.furtherIndexes) {
      const others = uniq([
        warning.otherIndex,
        ...warning.furtherIndexes,
      ]).filter((other) => other !== owner);
      warning.otherIndex = others[0] ?? owner;
      warning.furtherIndexes = others.slice(1);
    }
    const coversOneRow =
      warning.type === "redundant" && warning.otherIndex !== owner;
    if (coversOneRow) continue;
    if (warning.type === "conflict" || !warnings.has(owner)) {
      warnings.set(owner, warning);
    }
  }
  for (const [owner, otherIndex] of coveredBy) {
    if (warnings.get(owner)?.type !== "conflict") {
      warnings.set(owner, { type: "redundant", otherIndex });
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

// Keyed by the row's index. Compares the rows as written, never group members.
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
        flagOnce(redundant, index, {
          type: "redundant",
          otherIndex: earlierIndex,
        });
      } else if (savedGroupRowImplies(row, earlier)) {
        flagOnce(redundant, earlierIndex, {
          type: "redundant",
          otherIndex: index,
        });
      }
    });

    if (row.match === "none") return;
    const excluders = savedGroups.flatMap((other, otherIndex) =>
      other.match === "none" && other.ids.some((id) => row.ids.includes(id))
        ? [otherIndex]
        : [],
    );
    if (!excluders.length) return;
    const excludes = (excluder: number, id: string) =>
      savedGroups[excluder].ids.includes(id);
    const sufficient = excluders.find(
      (excluder) =>
        row.match === "all" || row.ids.every((id) => excludes(excluder, id)),
    );
    if (sufficient !== undefined) {
      conflicting.set(Math.max(index, sufficient), {
        type: "conflict",
        otherIndex: Math.min(index, sufficient),
      });
      return;
    }
    const unmatchable = row.ids.filter((id) =>
      excluders.some((excluder) => excludes(excluder, id)),
    );
    const flagged = Math.max(index, ...excluders);
    const [otherIndex, ...furtherIndexes] = [index, ...excluders].filter(
      (involved) => involved !== flagged,
    );
    if (unmatchable.length === row.ids.length) {
      flagOnce(conflicting, flagged, {
        type: "conflict",
        otherIndex,
        furtherIndexes,
      });
    } else {
      flagOnce(partial, flagged, { type: "partial", otherIndex, unmatchable });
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
  const direction = warning.otherIndex < index ? "above" : "below";
  const other = `the ${subject} ${direction}`;
  switch (warning.type) {
    case "conflict":
      return warning.furtherIndexes?.length
        ? `Conflicts with the ${subject}s ${direction}, so no one can match them all`
        : `Conflicts with ${other}, so no one can match both`;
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
