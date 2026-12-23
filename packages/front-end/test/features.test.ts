import stringify from "json-stringify-pretty-compact";
import {
  AttributeData,
  condToJson,
  getDefaultOperator,
  getHoldoutRuleId,
  hasAtMostOneRow,
  jsonToConds,
} from "@/services/features";

describe("json <-> conds", () => {
  const attributeMap: Map<string, AttributeData> = new Map();
  attributeMap.set("str", {
    attribute: "str",
    datatype: "string",
    array: false,
    enum: [],
    identifier: false,
    archived: false,
  });
  attributeMap.set("num", {
    attribute: "num",
    datatype: "number",
    array: false,
    enum: [],
    identifier: false,
    archived: false,
  });
  attributeMap.set("bool", {
    attribute: "bool",
    datatype: "boolean",
    array: false,
    enum: [],
    identifier: false,
    archived: false,
  });
  attributeMap.set("enum", {
    attribute: "enum",
    datatype: "string",
    array: false,
    enum: ["foo", "bar"],
    identifier: false,
    archived: false,
  });
  attributeMap.set("str_arr", {
    attribute: "str_arr",
    datatype: "string",
    array: true,
    enum: [],
    identifier: false,
    archived: false,
  });
  attributeMap.set("num_arr", {
    attribute: "num_arr",
    datatype: "number",
    array: true,
    enum: [],
    identifier: false,
    archived: false,
  });
  attributeMap.set("str_arr_enum", {
    attribute: "str_arr_enum",
    datatype: "string",
    array: true,
    enum: ["a", "b", "c"],
    identifier: false,
    archived: false,
  });
  attributeMap.set("num_arr_enum", {
    attribute: "num_arr_enum",
    datatype: "number",
    array: true,
    enum: ["1", "2", "3"],
    identifier: false,
    archived: false,
  });

  // Global operators
  it("$exists operator", () => {
    const json = stringify({ str: { $exists: true } });
    const conds = [[{ field: "str", operator: "$exists", value: "" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("$notExists operator", () => {
    const json = stringify({ str: { $exists: false } });
    const conds = [[{ field: "str", operator: "$notExists", value: "" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });

  // String operators
  it("string - simple eq", () => {
    const json = stringify({ str: "bar" });
    const conds = [[{ field: "str", operator: "$eq", value: "bar" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("string - $eq operator", () => {
    const json = stringify({ str: { $eq: "bar" } });
    const conds = [[{ field: "str", operator: "$eq", value: "bar" }]];
    const simplifiedJSON = stringify({ str: "bar" });
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(simplifiedJSON);
  });
  it("string - $ne operator", () => {
    const json = stringify({ str: { $ne: "bar" } });
    const conds = [[{ field: "str", operator: "$ne", value: "bar" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("string - $regex operator", () => {
    const json = stringify({ str: { $regex: "url\\.com" } });
    const conds = [[{ field: "str", operator: "$regex", value: "url\\.com" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("string - $notRegex operator", () => {
    const json = stringify({ str: { $not: { $regex: "url\\.com" } } });
    const conds = [
      [{ field: "str", operator: "$notRegex", value: "url\\.com" }],
    ];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("string - $regexi operator", () => {
    const json = stringify({ str: { $regexi: "url\\.com" } });
    const conds = [[{ field: "str", operator: "$regexi", value: "url\\.com" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("string - $notRegexi operator", () => {
    const json = stringify({ str: { $not: { $regexi: "url\\.com" } } });
    const conds = [
      [{ field: "str", operator: "$notRegexi", value: "url\\.com" }],
    ];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("string - $gt operator", () => {
    const json = stringify({ str: { $gt: "abc" } });
    const conds = [[{ field: "str", operator: "$gt", value: "abc" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("string - $in operator", () => {
    const json = stringify({ str: { $in: ["a", "b"] } });
    const conds = [[{ field: "str", operator: "$in", value: "a, b" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("string - $nin operator", () => {
    const json = stringify({ str: { $nin: ["a", "b"] } });
    const conds = [[{ field: "str", operator: "$nin", value: "a, b" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("string - $inGroup operator", () => {
    const json = stringify({ str: { $inGroup: "abc" } });
    const conds = [[{ field: "str", operator: "$inGroup", value: "abc" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("string - $notInGroup operator", () => {
    const json = stringify({ str: { $notInGroup: "abc" } });
    const conds = [[{ field: "str", operator: "$notInGroup", value: "abc" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });

  // Number operators
  it("number - simple eq", () => {
    const json = stringify({ num: 10 });
    const conds = [[{ field: "num", operator: "$eq", value: "10" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("number - $eq operator", () => {
    const json = stringify({ num: { $eq: 10 } });
    const conds = [[{ field: "num", operator: "$eq", value: "10" }]];
    const simplifiedJSON = stringify({ num: 10 });
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(simplifiedJSON);
  });
  it("number - $ne operator", () => {
    const json = stringify({ num: { $ne: 10 } });
    const conds = [[{ field: "num", operator: "$ne", value: "10" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("number - $gt operator", () => {
    const json = stringify({ num: { $gt: 10 } });
    const conds = [[{ field: "num", operator: "$gt", value: "10" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("number - $gt and $lt", () => {
    const json = stringify({ num: { $gt: 5, $lt: 10 } });
    const conds = [
      [
        { field: "num", operator: "$gt", value: "5" },
        { field: "num", operator: "$lt", value: "10" },
      ],
    ];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("number - $in operator", () => {
    const json = stringify({ num: { $in: [1, 2, 3] } });
    const conds = [[{ field: "num", operator: "$in", value: "1, 2, 3" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });

  // Boolean operators
  it("bool - simple true", () => {
    const json = stringify({ bool: true });
    const conds = [[{ field: "bool", operator: "$true", value: "" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("bool - $eq true", () => {
    const json = stringify({ bool: { $eq: true } });
    const conds = [[{ field: "bool", operator: "$true", value: "" }]];
    const simplifiedJson = stringify({ bool: true });
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(simplifiedJson);
  });
  it("bool - simple false", () => {
    const json = stringify({ bool: false });
    const conds = [[{ field: "bool", operator: "$false", value: "" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("bool - $eq false", () => {
    const json = stringify({ bool: { $eq: false } });
    const conds = [[{ field: "bool", operator: "$false", value: "" }]];
    const simplifiedJson = stringify({ bool: false });
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(simplifiedJson);
  });
  // A boolean literal under any operator other than $eq has no simple-editor
  // equivalent, so the simple editor must opt out rather than rewrite it.
  it("bool - $ne true requires advanced mode", () => {
    const json = stringify({ bool: { $ne: true } });
    expect(jsonToConds(json, attributeMap)).toEqual(null);
  });
  it("bool - $ne false requires advanced mode", () => {
    const json = stringify({ bool: { $ne: false } });
    expect(jsonToConds(json, attributeMap)).toEqual(null);
  });
  it("$ne boolean on a non-boolean attribute requires advanced mode", () => {
    const json = stringify({ str: { $ne: true } });
    expect(jsonToConds(json, attributeMap)).toEqual(null);
  });
  it("$ne boolean inside $or requires advanced mode", () => {
    const json = stringify({ $or: [{ bool: { $ne: true } }, { str: "a" }] });
    expect(jsonToConds(json, attributeMap)).toEqual(null);
  });
  it("boolean literal under a comparison operator requires advanced mode", () => {
    expect(
      jsonToConds(stringify({ num: { $lt: true } }), attributeMap),
    ).toEqual(null);
    expect(
      jsonToConds(stringify({ str: { $gt: false } }), attributeMap),
    ).toEqual(null);
  });

  // Array operators
  it("str_arr - $includes", () => {
    const json = stringify({ str_arr: { $elemMatch: { $eq: "foo" } } });
    const conds = [[{ field: "str_arr", operator: "$includes", value: "foo" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("str_arr - $notIncludes", () => {
    const json = stringify({
      str_arr: { $not: { $elemMatch: { $eq: "foo" } } },
    });
    const conds = [
      [{ field: "str_arr", operator: "$notIncludes", value: "foo" }],
    ];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("str_arr - $empty", () => {
    const json = stringify({ str_arr: { $size: 0 } });
    const conds = [[{ field: "str_arr", operator: "$empty", value: "" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("str_arr - $notEmpty", () => {
    const json = stringify({ str_arr: { $size: { $gt: 0 } } });
    const conds = [[{ field: "str_arr", operator: "$notEmpty", value: "" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("str_arr_enum - $in", () => {
    const json = stringify({ str_arr_enum: { $in: ["a", "b"] } });
    const conds = [[{ field: "str_arr_enum", operator: "$in", value: "a, b" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("str_arr_enum - $nin", () => {
    const json = stringify({ str_arr_enum: { $nin: ["a", "b"] } });
    const conds = [
      [{ field: "str_arr_enum", operator: "$nin", value: "a, b" }],
    ];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("num_arr_enum - $in coerces to numbers", () => {
    const json = stringify({ num_arr_enum: { $in: [1, 2] } });
    const conds = [[{ field: "num_arr_enum", operator: "$in", value: "1, 2" }]];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("$savedGroups $in", () => {
    const json = stringify({ $savedGroups: ["sg_1", "sg_2"] });
    const conds = [
      [{ field: "$savedGroups", operator: "$in", value: "sg_1, sg_2" }],
    ];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("$savedGroups $nin", () => {
    const json = stringify({ $not: { $savedGroups: ["sg_1", "sg_2"] } });
    const conds = [
      [{ field: "$notSavedGroups", operator: "$nin", value: "sg_1, sg_2" }],
    ];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("$notSavedGroups operator directly", () => {
    // Test that $notSavedGroups field with $nin operator generates correct JSON
    const json = stringify({ $not: { $savedGroups: ["sg_1"] } });
    const conds = [
      [{ field: "$notSavedGroups", operator: "$nin", value: "sg_1" }],
    ];
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });
  it("combines required groups but keeps each exclusion separate", () => {
    const json = stringify({
      $and: [
        {
          $savedGroups: ["sg_1", "sg_2"],
          $not: { $savedGroups: ["sg_3"] },
        },
        { $not: { $savedGroups: ["sg_4"] } },
      ],
    });
    const conds = [
      [
        { field: "$savedGroups", operator: "$in", value: "sg_1" },
        { field: "$savedGroups", operator: "$in", value: "sg_2" },
        { field: "$notSavedGroups", operator: "$nin", value: "sg_3" },
        { field: "$notSavedGroups", operator: "$nin", value: "sg_4" },
      ],
    ];
    expect(condToJson(conds, attributeMap)).toEqual(json);
    expect(jsonToConds(json, attributeMap)).toEqual([
      [conds[0][2], { ...conds[0][0], value: "sg_1, sg_2" }, conds[0][3]],
    ]);
  });
  it("excludes users in either saved group when the rows are joined by AND", () => {
    const json = stringify({
      $and: [
        { $not: { $savedGroups: ["sg_1"] } },
        { $not: { $savedGroups: ["sg_2"] } },
      ],
    });
    const conds = [
      [
        { field: "$notSavedGroups", operator: "$nin", value: "sg_1" },
        { field: "$notSavedGroups", operator: "$nin", value: "sg_2" },
      ],
    ];
    expect(condToJson(conds, attributeMap)).toEqual(json);
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
  });
  it("preserves multi-group exclusions alongside repeated attributes in an OR branch", () => {
    const conds = [
      [
        { field: "$notSavedGroups", operator: "$nin", value: "sg_1, sg_2" },
        { field: "str", operator: "$ne", value: "a" },
        { field: "$notSavedGroups", operator: "$nin", value: "sg_3" },
        { field: "str", operator: "$ne", value: "b" },
      ],
      [{ field: "str", operator: "$eq", value: "c" }],
    ];
    const json = condToJson(conds, attributeMap);
    expect(JSON.parse(json)).toEqual({
      $or: [
        {
          $and: [
            { str: { $ne: "a" }, $not: { $savedGroups: ["sg_1", "sg_2"] } },
            { str: { $ne: "b" }, $not: { $savedGroups: ["sg_3"] } },
          ],
        },
        { str: "c" },
      ],
    });
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
  });

  it("$or operator", () => {
    const json = stringify({ $or: [{ num: 10 }, { num: 20 }] });
    const conds = [
      [{ field: "num", operator: "$eq", value: "10" }],
      [{ field: "num", operator: "$eq", value: "20" }],
    ];
    expect(jsonToConds(json, attributeMap)).toEqual(conds);
    expect(condToJson(conds, attributeMap)).toEqual(json);
  });

  it("keeps every includes row in the same AND group", () => {
    const values = ["electricity", "gas", "heat", "solar"];
    const rows = values.map((value) => ({
      field: "str_arr",
      operator: "$includes",
      value,
    }));
    const json = stringify({
      $and: values.map((value) => ({
        str_arr: { $elemMatch: { $eq: value } },
      })),
    });
    expect(condToJson([rows], attributeMap)).toEqual(json);
    expect(jsonToConds(json, attributeMap)).toEqual([rows]);
  });

  it("preserves repeated exclusions inside one OR branch and keeps ranges compact", () => {
    const groups = [
      [
        { field: "str", operator: "$ne", value: "a" },
        { field: "str", operator: "$ne", value: "b" },
      ],
      [
        { field: "num", operator: "$gte", value: "18" },
        { field: "num", operator: "$lt", value: "25" },
      ],
    ];
    const json = stringify({
      $or: [
        { $and: [{ str: { $ne: "a" } }, { str: { $ne: "b" } }] },
        { num: { $gte: 18, $lt: 25 } },
      ],
    });
    expect(condToJson(groups, attributeMap)).toEqual(json);
    expect(jsonToConds(json, attributeMap)).toEqual(groups);
  });

  it("preserves distinct operators that both serialize as $not", () => {
    const rows = [
      { field: "str", operator: "$notRegex", value: "^a" },
      { field: "str", operator: "$notRegexi", value: "z$" },
    ];
    const json = stringify({
      $and: [
        { str: { $not: { $regex: "^a" } } },
        { str: { $not: { $regexi: "z$" } } },
      ],
    });
    expect(condToJson([rows], attributeMap)).toEqual(json);
    expect(jsonToConds(json, attributeMap)).toEqual([rows]);
  });

  it("keeps contradictory scalar equalities as AND", () => {
    const json = stringify({ $and: [{ num: 0 }, { num: 1 }] });
    const rows = [
      { field: "num", operator: "$eq", value: "0" },
      { field: "num", operator: "$eq", value: "1" },
    ];
    expect(jsonToConds(json, attributeMap)).toEqual([rows]);
    expect(condToJson([rows], attributeMap)).toEqual(json);
  });

  it("keeps repeated numeric array exclusions with saved groups", () => {
    const rows = [
      { field: "num_arr", operator: "$notIncludes", value: "0" },
      { field: "$savedGroups", operator: "$in", value: "sg_1" },
      { field: "num_arr", operator: "$notIncludes", value: "2" },
      { field: "$savedGroups", operator: "$in", value: "sg_2" },
    ];
    const json = condToJson([rows], attributeMap);
    expect(JSON.parse(json)).toEqual({
      $and: [
        {
          num_arr: { $not: { $elemMatch: { $eq: 0 } } },
          $savedGroups: ["sg_1", "sg_2"],
        },
        { num_arr: { $not: { $elemMatch: { $eq: 2 } } } },
      ],
    });
    expect(jsonToConds(json, attributeMap)).toEqual([
      [rows[0], { ...rows[1], value: "sg_1, sg_2" }, rows[2]],
    ]);
  });

  // Advanced mode
  it.each([
    { $and: [] },
    { $and: [{ num: "1" }, { num: "2" }] },
    {
      $and: [
        { $not: { $savedGroups: ["a"] } },
        { $not: { $savedGroups: ["b"], str: "c" } },
      ],
    },
    { $and: [{ str: "a" }], num: 2 },
    { $and: [{ str: "a" }, { $or: [{ num: 2 }, { num: 3 }] }] },
    { $and: [{ str: "a" }, { unknown: 2 }] },
  ])("keeps unsupported AND conditions in advanced mode: %j", (condition) => {
    expect(jsonToConds(stringify(condition), attributeMap)).toBeNull();
  });
  it("unknown attribute", () => {
    const json = stringify({ unknown: "foo" });
    expect(jsonToConds(json, attributeMap)).toEqual(null);
  });
  it("double negative", () => {
    const json = stringify({ num: { $not: { $ne: 10 } } });
    expect(jsonToConds(json, attributeMap)).toEqual(null);
  });
  it("unknown operator", () => {
    const json = stringify({ num: { $foo: 10 } });
    expect(jsonToConds(json, attributeMap)).toEqual(null);
  });
  it("nested $or", () => {
    const json = stringify({ $or: [{ num: 10 }, { $or: [{ num: 20 }] }] });
    expect(jsonToConds(json, attributeMap)).toEqual(null);
  });
  it("$or with other fields", () => {
    const json = stringify({ $or: [{ num: 10 }], num: 20 });
    expect(jsonToConds(json, attributeMap)).toEqual(null);
  });
  it("$nor", () => {
    const json = stringify({ $nor: [{ num: 10 }] });
    expect(jsonToConds(json, attributeMap)).toEqual(null);
  });
  it("null values", () => {
    const json = stringify({ str: null });
    expect(jsonToConds(json, attributeMap)).toEqual(null);
  });
  it("array values", () => {
    const json = stringify({ str_arr: ["a", "b", "c"] });
    expect(jsonToConds(json, attributeMap)).toEqual(null);
  });
  it("object values", () => {
    const json = stringify({ str_arr: { "0": "a" } });
    expect(jsonToConds(json, attributeMap)).toEqual(null);
  });
  it("$elemMatch null values", () => {
    const json = stringify({ str_arr: { $elemMatch: { $eq: null } } });
    expect(jsonToConds(json, attributeMap)).toEqual(null);
  });
  it("$not $elemMatch null values", () => {
    const json = stringify({
      str_arr: { $not: { $elemMatch: { $eq: null } } },
    });
    expect(jsonToConds(json, attributeMap)).toEqual(null);
  });
  it("$not $regex null", () => {
    const json = stringify({ str: { $not: { $regex: null } } });
    expect(jsonToConds(json, attributeMap)).toEqual(null);
  });
  it("string - $in operator - string contains comma", () => {
    const json = stringify({ str: { $in: ["a,b", "c,d"] } });
    expect(jsonToConds(json, attributeMap)).toEqual(null);
  });
  /* TODO: This test case fails right now
  it("string - $in operator, commas", () => {
    const json = stringify({ str: { $in: ["a,", "b"] } });
    expect(jsonToConds(json, attributeMap)).toEqual(null);
  });
  */
  /* TODO: This test case fails right now
  it("number - $in operator, invalid types", () => {
    const json = stringify({ num: { $in: [1, "foo"] } });
    expect(jsonToConds(json, attributeMap)).toEqual(null);
  });
  */
});

describe("hasAtMostOneRow", () => {
  const value = new Map<string, AttributeData>([
    [
      "value",
      {
        attribute: "value",
        datatype: "string",
        array: false,
        identifier: false,
        enum: [],
        archived: false,
      },
    ],
  ]);

  it.each([
    ["{}", true],
    ['{"value": "pro"}', true],
    [
      '{"$and": [{"value": {"$ne": "free"}}, {"value": {"$ne": "trial"}}]}',
      false,
    ],
    ['{"value": {"$gt": "a", "$lt": "c"}}', false],
    ['{"value": {"$type": "string"}}', false],
  ])("%s -> %s", (json, expected) => {
    expect(hasAtMostOneRow(json, value)).toBe(expected);
  });
});

describe("getDefaultOperator", () => {
  const attr = (overrides: Partial<AttributeData>): AttributeData => ({
    attribute: "a",
    datatype: "string",
    array: false,
    enum: [],
    identifier: false,
    archived: false,
    ...overrides,
  });

  it("returns $true for booleans", () => {
    expect(getDefaultOperator(attr({ datatype: "boolean" }))).toBe("$true");
  });
  it("returns $includes for an unconstrained array", () => {
    expect(getDefaultOperator(attr({ array: true }))).toBe("$includes");
  });
  it("returns $in for an enum-constrained array", () => {
    expect(getDefaultOperator(attr({ array: true, enum: ["a", "b"] }))).toBe(
      "$in",
    );
  });
  it("returns $veq for version-formatted strings", () => {
    expect(getDefaultOperator(attr({ format: "version" }))).toBe("$veq");
  });
  it("returns $eq for a plain string", () => {
    expect(getDefaultOperator(attr({}))).toBe("$eq");
  });
});

describe("getHoldoutRuleId", () => {
  it("matches the id the SDK payload gives a holdout rule", () => {
    // md5("my-flag" + "hld_123"), as back-end util/features.ts builds it.
    expect(getHoldoutRuleId("my-flag", "hld_123")).toBe(
      "holdout_cbfe39c52d8cfeae7d02accf398a65ee",
    );
  });
});
