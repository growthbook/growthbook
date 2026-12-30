import { evalCondition } from "@growthbook/growthbook";
import { SavedGroupTargeting } from "shared/types/feature";
import { AttributeData, Condition, condToJson } from "@/services/features";
import { validateSavedGroupTargeting } from "@/components/Features/SavedGroupTargetingField";
import {
  ConditionWarning,
  getConditionWarnings,
  getPrerequisiteWarnings,
  getSavedGroupTargetingWarnings,
} from "@/services/conditionWarnings";

function attribute(
  name: string,
  datatype: AttributeData["datatype"],
  extra: Partial<AttributeData> = {},
): [string, AttributeData] {
  return [
    name,
    {
      attribute: name,
      datatype,
      array: false,
      identifier: false,
      enum: [],
      archived: false,
      ...extra,
    },
  ];
}

const attributes = new Map([
  attribute("id", "string"),
  attribute("other", "string"),
  attribute("age", "number"),
  attribute("admin", "boolean"),
  attribute("version", "string", { format: "version" }),
  attribute("tags", "string", { array: true }),
]);

type Row = [field: string, operator: string, value?: string];
type Expected = Record<
  number,
  [
    type: ConditionWarning["type"],
    otherIndex: number,
    unmatchableOrFurtherIndexes?: string[] | number[],
  ]
>;

const toConds = (rows: Row[]): Condition[] =>
  rows.map(([field, operator, value = ""]) => ({ field, operator, value }));

const cases: [name: string, rows: Row[], expected: Expected][] = [
  [
    "two different values",
    [
      ["id", "$eq", "1"],
      ["id", "$eq", "2"],
    ],
    { 1: ["conflict", 0] },
  ],
  [
    "the same condition twice",
    [
      ["id", "$eq", "a"],
      ["id", "$eq", "a"],
    ],
    { 1: ["redundant", 0] },
  ],
  [
    "a value and its exclusion",
    [
      ["id", "$eq", "a"],
      ["id", "$ne", "a"],
    ],
    { 1: ["conflict", 0] },
  ],
  [
    "an exclusion the value already rules out",
    [
      ["id", "$eq", "a"],
      ["id", "$ne", "b"],
    ],
    { 1: ["redundant", 0] },
  ],
  [
    "an earlier exclusion a later value rules out",
    [
      ["id", "$ne", "b"],
      ["id", "$eq", "a"],
    ],
    { 0: ["redundant", 1] },
  ],
  [
    "overlapping lists",
    [
      ["id", "$in", "a, b"],
      ["id", "$in", "b, c"],
    ],
    { 1: ["partial", 0, ["a", "c"]] },
  ],
  [
    "a list ruled out one value at a time",
    [
      ["id", "$in", "a, b"],
      ["id", "$ne", "a"],
      ["id", "$ne", "b"],
    ],
    { 1: ["partial", 0, ["a"]], 2: ["conflict", 0, [1]] },
  ],
  [
    "a case-insensitive list and an unrelated exclusion",
    [
      ["id", "$ini", "b, c"],
      ["id", "$ne", "a"],
    ],
    { 1: ["redundant", 0] },
  ],
  [
    "a version and a different version excluded",
    [
      ["version", "$veq", "1.0.0"],
      ["version", "$vne", "2.0.0"],
    ],
    { 1: ["redundant", 0] },
  ],
  [
    "a version list with one version excluded",
    [
      ["version", "$in", "1.0.0, 2.0.0"],
      ["version", "$vne", "1.0.0"],
    ],
    { 1: ["partial", 0, ["1.0.0"]] },
  ],
  [
    "requiring and excluding the same nested saved group",
    [
      ["$savedGroups", "", "g1, g2"],
      ["$notSavedGroups", "", "g1"],
    ],
    { 1: ["conflict", 0] },
  ],
  [
    "a list and an exclusion sharing a value",
    [
      ["id", "$in", "1, 2"],
      ["id", "$nin", "1, 5"],
    ],
    { 1: ["partial", 0, ["1"]] },
  ],
  [
    "a list partly outside a range",
    [
      ["age", "$gt", "3"],
      ["age", "$in", "1, 5, 10"],
    ],
    { 1: ["partial", 0, ["1"]] },
  ],
  [
    "a string range excludes 1 but allows 10 under numeric comparison",
    [
      ["id", "$gte", "5"],
      ["id", "$in", "1, 5, 10"],
    ],
    { 1: ["partial", 0, ["1"]] },
  ],
  [
    "a list attribute with a listed value excluded",
    [
      ["tags", "$in", "a, b"],
      ["tags", "$nin", "a"],
    ],
    { 1: ["partial", 0, ["a"]] },
  ],
  [
    "a case-insensitive list and a case-sensitive exclusion",
    [
      ["id", "$ini", "a, b"],
      ["id", "$nin", "a"],
    ],
    {},
  ],
  [
    "a list that is fully excluded",
    [
      ["id", "$in", "a, b"],
      ["id", "$nin", "a, b, c"],
    ],
    { 1: ["conflict", 0] },
  ],
  [
    "a case-insensitive list covering an exact value",
    [
      ["id", "$ini", "A"],
      ["id", "$eq", "a"],
    ],
    { 0: ["redundant", 1] },
  ],
  [
    "a case-insensitive list with one casing excluded",
    [
      ["id", "$ini", "A"],
      ["id", "$ne", "a"],
    ],
    {},
  ],
  [
    "two patterns",
    [
      ["id", "$regex", "^a"],
      ["id", "$regex", "b$"],
    ],
    {},
  ],
  [
    "a pattern and its negation",
    [
      ["id", "$regex", "^a"],
      ["id", "$notRegex", "^a"],
    ],
    { 1: ["conflict", 0] },
  ],
  [
    "NULL and a value",
    [
      ["id", "$notExists"],
      ["id", "$eq", "a"],
    ],
    { 1: ["conflict", 0] },
  ],
  [
    "not NULL and a value",
    [
      ["id", "$exists"],
      ["id", "$eq", "a"],
    ],
    { 0: ["redundant", 1] },
  ],
  [
    "NULL and an exclusion",
    [
      ["id", "$notExists"],
      ["id", "$ne", "a"],
    ],
    { 1: ["redundant", 0] },
  ],
  [
    "a string range that is empty as text and as numbers",
    [
      ["id", "$gt", "1"],
      ["id", "$lt", "0"],
    ],
    { 1: ["conflict", 0] },
  ],
  [
    "a string value outside the range",
    [
      ["id", "$eq", "5"],
      ["id", "$gt", "7"],
    ],
    { 1: ["conflict", 0] },
  ],
  [
    "a string value inside the range",
    [
      ["id", "$eq", "b"],
      ["id", "$gt", "a"],
    ],
    { 1: ["redundant", 0] },
  ],
  [
    "a looser later string bound",
    [
      ["id", "$gt", "b"],
      ["id", "$gt", "a"],
    ],
    { 1: ["redundant", 0] },
  ],
  [
    "a string exclusion outside the range",
    [
      ["id", "$gt", "a"],
      ["id", "$ne", "A"],
    ],
    { 1: ["redundant", 0] },
  ],
  [
    "an empty number range",
    [
      ["age", "$gt", "5"],
      ["age", "$lt", "3"],
    ],
    { 1: ["conflict", 0] },
  ],
  [
    "a looser earlier bound",
    [
      ["age", "$gt", "3"],
      ["age", "$gt", "5"],
    ],
    { 0: ["redundant", 1] },
  ],
  [
    "true and false",
    [
      ["admin", "$true"],
      ["admin", "$false"],
    ],
    { 1: ["conflict", 0] },
  ],
  [
    "a version and its exclusion",
    [
      ["version", "$veq", "1.0.0"],
      ["version", "$vne", "1.0.0"],
    ],
    { 1: ["conflict", 0] },
  ],
  [
    "an empty version range",
    [
      ["version", "$vgt", "2.0.0"],
      ["version", "$vlt", "1.0.0"],
    ],
    { 1: ["conflict", 0] },
  ],
  [
    "a list including two values",
    [
      ["tags", "$includes", "a"],
      ["tags", "$includes", "b"],
    ],
    {},
  ],
  [
    "a list including and not including a value",
    [
      ["tags", "$includes", "a"],
      ["tags", "$notIncludes", "a"],
    ],
    { 1: ["conflict", 0] },
  ],
  [
    "a list including any of two separate sets",
    [
      ["tags", "$in", "a, b"],
      ["tags", "$in", "c"],
    ],
    {},
  ],
  [
    "an empty list including a value",
    [
      ["tags", "$empty"],
      ["tags", "$includes", "a"],
    ],
    { 1: ["conflict", 0] },
  ],
  [
    "an empty list not including a value",
    [
      ["tags", "$empty"],
      ["tags", "$notIncludes", "a"],
    ],
    { 1: ["redundant", 0] },
  ],
  [
    "a list including a value and not empty",
    [
      ["tags", "$includes", "a"],
      ["tags", "$notEmpty"],
    ],
    { 1: ["redundant", 0] },
  ],
];

describe("getConditionWarnings", () => {
  it.each(cases)("%s", (_, rows, expected) => {
    const conds = toConds(rows);
    const warnings = getConditionWarnings(conds, attributes);

    expect(
      Object.fromEntries(
        [...warnings].map(([i, w]) => [
          i,
          w.type === "partial"
            ? [w.type, w.otherIndex, w.unmatchable]
            : w.type === "conflict" && w.furtherIndexes
              ? [w.type, w.otherIndex, w.furtherIndexes]
              : [w.type, w.otherIndex],
        ]),
      ),
    ).toEqual(expected);
  });

  it.each<[string, Row[]]>([
    [
      "a row still being filled in",
      [
        ["id", "$eq", "a"],
        ["id", "$eq", ""],
      ],
    ],
    [
      "different attributes",
      [
        ["id", "$eq", "1"],
        ["other", "$eq", "2"],
      ],
    ],
    [
      "a case-insensitive value another casing of which is in range",
      [
        ["id", "$ini", "a"],
        ["id", "$lt", "a"],
      ],
    ],
    [
      "nested saved groups excluded together",
      [
        ["$savedGroups", "", "g1, g2"],
        ["$notSavedGroups", "", "g1, g2"],
      ],
    ],
    [
      "a string range that is only empty as text",
      [
        ["id", "$gt", "9"],
        ["id", "$lt", "10"],
      ],
    ],
    [
      "a string value that is only outside the range as text",
      [
        ["id", "$eq", "10"],
        ["id", "$gt", "9"],
      ],
    ],
  ])("ignores %s", (_, rows) => {
    expect(getConditionWarnings(toConds(rows), attributes).size).toBe(0);
  });
});

describe("getPrerequisiteWarnings", () => {
  const valueAttribute = (datatype: AttributeData["datatype"]) =>
    new Map([attribute("value", datatype)]);
  const live = `{"value": {"$exists": true}}`;
  const notLive = `{"value": {"$exists": false}}`;

  it("checks prerequisites on the same feature together", () => {
    const warnings = getPrerequisiteWarnings(
      [
        { id: "config", condition: live },
        { id: "other", condition: notLive },
        { id: "config", condition: notLive },
      ],
      [
        valueAttribute("string"),
        valueAttribute("string"),
        valueAttribute("string"),
      ],
    );
    expect([...warnings]).toEqual([[2, { type: "conflict", otherIndex: 0 }]]);
  });

  it.each([
    `{"value": {"$gt": 3, "$lt": 1}}`,
    `{"$and": [{"value": {"$gt": 3}}, {"value": {"$lt": 1}}]}`,
  ])("flags a prerequisite whose own conditions conflict: %s", (condition) => {
    const warnings = getPrerequisiteWarnings(
      [{ id: "limit", condition }],
      [valueAttribute("number")],
    );
    expect([...warnings]).toEqual([[0, { type: "conflict", otherIndex: 0 }]]);
  });

  it("ignores operands the SDK would not treat as the same value", () => {
    const warnings = getPrerequisiteWarnings(
      [
        {
          id: "limit",
          condition: `{"$and": [{"value": 1}, {"value": {"$ne": "1"}}]}`,
        },
      ],
      [valueAttribute("number")],
    );
    expect([...warnings]).toEqual([]);
  });
});

describe("getSavedGroupTargetingWarnings", () => {
  it.each<[string, SavedGroupTargeting[], [number, ConditionWarning][]]>([
    [
      "requiring and excluding the same group",
      [
        { match: "all", ids: ["a", "b"] },
        { match: "none", ids: ["a"] },
      ],
      [[1, { type: "conflict", otherIndex: 0 }]],
    ],
    [
      "excluding every group an any-of row lists, across rows",
      [
        { match: "none", ids: ["a"] },
        { match: "any", ids: ["a", "b"] },
        { match: "none", ids: ["b"] },
      ],
      [[2, { type: "conflict", otherIndex: 1, furtherIndexes: [0] }]],
    ],
    [
      "an any-of row one exclusion rules out, beside a narrower exclusion",
      [
        { match: "any", ids: ["a", "b"] },
        { match: "none", ids: ["a", "b"] },
        { match: "none", ids: ["a"] },
      ],
      [
        [2, { type: "redundant", otherIndex: 1 }],
        [1, { type: "conflict", otherIndex: 0 }],
      ],
    ],
    [
      "excluding some of the groups an any-of row lists",
      [
        { match: "any", ids: ["a", "b"] },
        { match: "none", ids: ["a", "c"] },
      ],
      [[1, { type: "partial", otherIndex: 0, unmatchable: ["a"] }]],
    ],
    [
      "a row another row already requires",
      [
        { match: "any", ids: ["a", "c"] },
        { match: "all", ids: ["a", "b"] },
        { match: "none", ids: ["d"] },
        { match: "none", ids: ["d", "e"] },
      ],
      [
        [0, { type: "redundant", otherIndex: 1 }],
        [2, { type: "redundant", otherIndex: 3 }],
      ],
    ],
  ])("%s", (_, savedGroups, expected) => {
    expect([...getSavedGroupTargetingWarnings(savedGroups)]).toEqual(expected);
  });

  it("only blocks saving when no one can match", () => {
    expect(() =>
      validateSavedGroupTargeting([
        { match: "any", ids: ["a", "b"] },
        { match: "none", ids: ["a"] },
      ]),
    ).not.toThrow();
    expect(() =>
      validateSavedGroupTargeting([
        { match: "any", ids: ["a"] },
        { match: "none", ids: ["a"] },
      ]),
    ).toThrow();
  });
});

// Samples follow the attribute's declared type, which the warnings trust.
type Operation = [operator: string, value?: string];
const each = (operators: string[], values: string[]): Operation[] =>
  operators.flatMap((op) => values.map((value): Operation => [op, value]));

const PRESENCE: Operation[] = [["$exists"], ["$notExists"]];
const RANGE = ["$gt", "$gte", "$lt", "$lte"];
const LISTS = ["$in", "$nin"];
const LISTS_ANY_CASE = [...LISTS, "$ini", "$nini"];
const LIST_STATES: Operation[] = [["$empty"], ["$notEmpty"], ...PRESENCE];

const SWEEPS: [
  name: string,
  attribute: AttributeData,
  operations: Operation[],
  // Whether every dead pair is expected to be flagged, not just no wrong flags.
  complete: boolean,
][] = [
  [
    "string",
    attribute("x", "string")[1],
    [
      ...each(["$eq", "$ne", ...RANGE], ["a", "b", "B"]),
      ...each(LISTS_ANY_CASE, ["a", "a, b", "b, c", "A, b"]),
      ...each(["$inGroup", "$notInGroup"], ["g1", "g2"]),
      ...PRESENCE,
    ],
    false,
  ],
  [
    "numeric string",
    attribute("x", "string")[1],
    [
      ...each(["$eq", "$ne", ...RANGE], ["5", "9", "10"]),
      ...each(LISTS, ["5, 10", "9, 10"]),
    ],
    false,
  ],
  [
    "number",
    attribute("x", "number")[1],
    [
      ...each(["$eq", "$ne", ...RANGE], ["1", "5"]),
      ...each(LISTS, ["1", "1, 5", "5, 7"]),
      ...PRESENCE,
    ],
    true,
  ],
  [
    "boolean",
    attribute("x", "boolean")[1],
    [["$true"], ["$false"], ...PRESENCE],
    true,
  ],
  [
    "version",
    attribute("x", "string", { format: "version" })[1],
    [
      ...each(
        ["$veq", "$vne", "$vgt", "$vgte", "$vlt", "$vlte"],
        ["1.0.0", "2.0.0"],
      ),
      ...each(LISTS, ["1.0.0", "1.0.0, 2.0.0", "2.0.0, 3.0.0"]),
      ...PRESENCE,
    ],
    true,
  ],
  [
    "string list",
    attribute("x", "string", { array: true })[1],
    [
      ...each(["$includes", "$notIncludes"], ["a", "b"]),
      ...each(LISTS_ANY_CASE, ["a", "a, b", "b, c", "A, b"]),
      ...LIST_STATES,
    ],
    true,
  ],
  [
    "number list",
    attribute("x", "number", { array: true })[1],
    [
      ...each(["$includes", "$notIncludes"], ["1", "5"]),
      ...each(LISTS, ["1", "1, 5", "5, 7"]),
      ...LIST_STATES,
    ],
    true,
  ],
];

const PLAIN_SAMPLES: unknown[] = [
  undefined,
  null,
  true,
  false,
  ...["", "a", "A", "aa", "b", "B", "bb", "c", "C", "d"],
  ...["1", "5", "7", "8", "9", "10", "11", "50", "95"],
  ...["0.9.0", "1.0.0", "1.5.0", "2.0.0", "2.5.0", "3.0.0", "4.0.0"],
  ...["v1.0.0", "2.0.0+build"],
  ...[-1, 0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 11],
];
const LIST_SAMPLES: unknown[] = [
  undefined,
  null,
  [],
  ...[["a"], ["A"], ["b"], ["B"], ["c"], ["C"], ["d"]],
  ...[
    ["a", "b"],
    ["a", "c"],
    ["b", "c"],
    ["a", "d"],
    ["a", "b", "c"],
  ],
  ...[
    ["a", "A"],
    ["A", "b"],
    ["a", "B"],
    ["b", "C"],
    ["A", "c"],
    ["A", "C"],
  ],
  ...[[1], [5], [7], [9], [1, 5], [1, 7], [5, 7], [1, 5, 7]],
];

function matching(conds: Condition[], attribute: AttributeData): string {
  const condition = JSON.parse(
    condToJson([conds], new Map([["x", attribute]])),
  );
  return JSON.stringify(
    (attribute.array ? LIST_SAMPLES : PLAIN_SAMPLES).map((value) =>
      evalCondition(value === undefined ? {} : { x: value }, condition, {
        savedGroups: { g1: ["a", "b"], g2: ["b", "c"] },
      }),
    ),
  );
}
const NO_MATCH = (attribute: AttributeData) =>
  JSON.stringify(
    (attribute.array ? LIST_SAMPLES : PLAIN_SAMPLES).map(() => false),
  );

const isAnyOf = (cond: Condition) => ["$in", "$ini"].includes(cond.operator);
const withoutValues = (cond: Condition, values: string[]): Condition => ({
  ...cond,
  value: cond.value
    .split(", ")
    .filter((v) => !values.includes(v) && !values.includes(v.toLowerCase()))
    .join(", "),
});
const describeConds = (conds: Condition[]) =>
  conds.map((c) => `${c.operator} ${c.value}`.trim()).join(" AND ");

function wrongWarnings(conds: Condition[], attribute: AttributeData): string[] {
  const all = matching(conds, attribute);
  const warnings = getConditionWarnings(conds, new Map([["x", attribute]]));
  return [...warnings].flatMap(([index, warning]) => {
    const unmatchable = warning.type === "partial" ? warning.unmatchable : [];
    const holds =
      warning.type === "conflict"
        ? all === NO_MATCH(attribute)
        : all ===
          matching(
            warning.type === "redundant"
              ? conds.filter((_, i) => i !== index)
              : conds.map((cond, i) =>
                  isAnyOf(cond) && [index, warning.otherIndex].includes(i)
                    ? withoutValues(cond, unmatchable)
                    : cond,
                ),
            attribute,
          );
    return holds ? [] : [`${warning.type}: ${describeConds(conds)}`];
  });
}

function missedWarning(conds: Condition[], attribute: AttributeData) {
  const all = matching(conds, attribute);
  const flagged = new Set(
    [...getConditionWarnings(conds, new Map([["x", attribute]])).values()].map(
      (warning) => warning.type,
    ),
  );
  const isDead = (changed: Condition[]) => matching(changed, attribute) === all;
  const expected =
    all === NO_MATCH(attribute)
      ? "conflict"
      : conds.some((_, i) =>
            isDead(conds.filter((other) => other !== conds[i])),
          )
        ? "redundant"
        : conds.some(
              (cond, i) =>
                isAnyOf(cond) &&
                cond.value
                  .split(", ")
                  .some((value) =>
                    isDead(
                      conds.map((c, j) =>
                        i === j ? withoutValues(c, [value]) : c,
                      ),
                    ),
                  ),
            )
          ? "partial"
          : null;
  return !expected || flagged.has(expected)
    ? []
    : [`${expected}: ${describeConds(conds)}`];
}

describe.each(SWEEPS)(
  "every pair of %s conditions",
  (_, attribute, operations, complete) => {
    const toSweepConds = (ops: Operation[]): Condition[] =>
      ops.map(([operator, value = ""]) => ({ field: "x", operator, value }));

    it("is only flagged when the SDK agrees", () => {
      const wrong = operations.flatMap((a) =>
        operations.flatMap((b) =>
          wrongWarnings(toSweepConds([a, b]), attribute),
        ),
      );
      expect(wrong).toEqual([]);
    });

    const triples = operations.flatMap((a) =>
      operations.flatMap((b) => operations.map((c) => toSweepConds([a, b, c]))),
    );

    it("is still right with a third row", () => {
      const wrong = triples.flatMap((conds) => wrongWarnings(conds, attribute));
      expect(wrong).toEqual([]);
    });

    it.runIf(complete)("is flagged whenever three rows match no one", () => {
      const missed = triples.filter((conds) => {
        const ignoresCase = conds.some((c) => c.operator.endsWith("ini"));
        const types = [
          ...getConditionWarnings(conds, new Map([["x", attribute]])).values(),
        ].map((warning) => warning.type);
        return (
          !ignoresCase &&
          matching(conds, attribute) === NO_MATCH(attribute) &&
          !types.includes("conflict")
        );
      });
      expect(missed.map(describeConds)).toEqual([]);
    });

    it.runIf(complete)("is flagged whenever part of it is dead", () => {
      const missed = operations.flatMap((a) =>
        operations.flatMap((b) =>
          missedWarning(toSweepConds([a, b]), attribute),
        ),
      );
      expect(missed).toEqual([]);
    });
  },
);

describe("every combination of prerequisites on one feature", () => {
  const CONDITIONS = [
    `{"value": {"$gt": 10}}`,
    `{"value": {"$gt": 5}}`,
    `{"value": {"$lt": 20}}`,
    `{"value": {"$lt": 3}}`,
    `{"value": 7}`,
    `{"value": {"$ne": 7}}`,
    `{"value": {"$ne": 15}}`,
    `{"value": {"$in": [7, 15]}}`,
    `{"value": {"$gt": 5, "$lt": 20}}`,
    `{"value": {"$gt": 10, "$lt": 3}}`,
    `{"value": {"$gt": 5, "$ne": 7}}`,
    `{"value": {"$in": [7, 15], "$ne": 15}}`,
  ];
  const SAMPLES = [undefined, 0, 2, 3, 4, 5, 6, 7, 8, 10, 11, 15, 19, 20, 25];
  const passing = (conditions: string[]) =>
    JSON.stringify(
      SAMPLES.filter((value) =>
        conditions.every((condition) =>
          evalCondition(
            value === undefined ? {} : { value },
            JSON.parse(condition),
          ),
        ),
      ),
    );
  const getWarnings = (conditions: string[]) =>
    getPrerequisiteWarnings(
      conditions.map((condition) => ({ id: "f", condition })),
      conditions.map(() => new Map([attribute("value", "number")])),
    );

  function wrongPrerequisiteWarnings(conditions: string[]): string[] {
    const all = passing(conditions);
    return [...getWarnings(conditions)].flatMap(([index, w]) => {
      const holds =
        w.type === "conflict"
          ? passing(
              [index, w.otherIndex, ...(w.furtherIndexes ?? [])].map(
                (i) => conditions[i],
              ),
            ) === "[]"
          : // Within one prerequisite, the row sweeps above apply.
            w.otherIndex === index ||
            (w.type === "redundant"
              ? all === passing(conditions.filter((_, i) => i !== index))
              : w.unmatchable.every(
                  (value) => !JSON.parse(all).includes(Number(value)),
                ));
      return holds
        ? []
        : [`${w.type} on ${index}: ${conditions.join(" AND ")}`];
    });
  }

  it("is only flagged when the SDK agrees", () => {
    const wrong = CONDITIONS.flatMap((a) =>
      CONDITIONS.flatMap((b) => [
        ...wrongPrerequisiteWarnings([a, b]),
        ...CONDITIONS.flatMap((c) => wrongPrerequisiteWarnings([a, b, c])),
      ]),
    );
    expect(wrong).toEqual([]);
  });

  it("flags every pair no one can pass or with a prerequisite to spare", () => {
    const missed = CONDITIONS.flatMap((a) =>
      CONDITIONS.flatMap((b) => {
        const all = passing([a, b]);
        const types = [...getWarnings([a, b]).values()].map((w) => w.type);
        const expected =
          all === "[]"
            ? "conflict"
            : [a, b].some((condition) => passing([condition]) === all)
              ? "redundant"
              : null;
        return !expected || types.includes(expected)
          ? []
          : [`${expected}: ${a} AND ${b}`];
      }),
    );
    expect(missed).toEqual([]);
  });
});

describe("every combination of saved group rows", () => {
  const groups = ["a", "b", "c"];
  const subsets = [1, 2, 3, 4, 5, 6, 7].map((mask) =>
    groups.filter((_, i) => mask & (1 << i)),
  );
  const memberships = [[], ...subsets];
  const allRows = (["all", "any", "none"] as const).flatMap((match) =>
    subsets.map((ids): SavedGroupTargeting => ({ match, ids })),
  );
  const passes = ({ match, ids }: SavedGroupTargeting, member: string[]) =>
    match === "all"
      ? ids.every((id) => member.includes(id))
      : ids.some((id) => member.includes(id)) === (match === "any");
  const matchingMembers = (rows: SavedGroupTargeting[]) =>
    JSON.stringify(
      memberships.filter((member) => rows.every((row) => passes(row, member))),
    );
  const describeRows = (rows: SavedGroupTargeting[]) =>
    rows.map((row) => `${row.match} ${row.ids}`).join(" AND ");

  function wrongGroupWarnings(rows: SavedGroupTargeting[]): string[] {
    const all = matchingMembers(rows);
    return [...getSavedGroupTargetingWarnings(rows)].flatMap(([index, w]) => {
      const unmatchable = w.type === "partial" ? w.unmatchable : [];
      const holds =
        w.type === "conflict"
          ? all === "[]"
          : all ===
            matchingMembers(
              w.type === "redundant"
                ? rows.filter((_, i) => i !== index)
                : rows.map((row) =>
                    row.match === "any"
                      ? {
                          ...row,
                          ids: row.ids.filter(
                            (id) => !unmatchable.includes(id),
                          ),
                        }
                      : row,
                  ),
            );
      return holds ? [] : [`${w.type}: ${describeRows(rows)}`];
    });
  }

  it("is only flagged when it holds for every membership", () => {
    const wrong = allRows.flatMap((a) =>
      allRows.flatMap((b) => [
        ...wrongGroupWarnings([a, b]),
        ...allRows.flatMap((c) => wrongGroupWarnings([a, b, c])),
      ]),
    );
    expect(wrong).toEqual([]);
  });

  it("flags every pair no one can match or with a row to spare", () => {
    const missed = allRows.flatMap((a) =>
      allRows.flatMap((b) => {
        const all = matchingMembers([a, b]);
        const types = [...getSavedGroupTargetingWarnings([a, b]).values()].map(
          (w) => w.type,
        );
        const expected =
          all === "[]"
            ? "conflict"
            : [a, b].some((row) => matchingMembers([row]) === all)
              ? "redundant"
              : null;
        return !expected || types.includes(expected)
          ? []
          : [`${expected}: ${describeRows([a, b])}`];
      }),
    );
    expect(missed).toEqual([]);
  });
});
