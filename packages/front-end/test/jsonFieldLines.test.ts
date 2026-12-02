import {
  formatJsonValue,
  getJsonLinePath,
  getJsonPathLine,
  getJsonPathsLines,
} from "@/components/Features/jsonFieldLines";

describe("formatJsonValue", () => {
  it("keeps what fits on one line, and inlines short arrays", () => {
    expect(formatJsonValue({ singlelineField: true })).toBe(
      '{ "singlelineField": true }',
    );
    expect(
      formatJsonValue({ foo: true, bar: ["a", "b"], baz: "x".repeat(60) }),
    ).toBe(
      [
        "{",
        '  "foo": true,',
        '  "bar": ["a", "b"],',
        `  "baz": "${"x".repeat(60)}"`,
        "}",
      ].join("\n"),
    );
  });

  it("gives each top-level key its own lines when keys are highlighted", () => {
    const text = formatJsonValue(
      { foo: true, bar: ["a", "b"] },
      { keysOnOwnLines: true },
    );
    expect(text).toBe(
      ["{", '  "foo": true,', '  "bar": ["a", "b"]', "}"].join("\n"),
    );
    expect(getJsonPathsLines(text, [["bar"]])).toEqual([3]);
  });

  it("breaks a nested value that doesn't fit beside its key", () => {
    const long = Array.from({ length: 12 }, (_, i) => `item-${i}`);
    const text = formatJsonValue({ list: long }, { keysOnOwnLines: true });
    expect(text.split("\n").every((line) => line.length <= 80)).toBe(true);
    expect(getJsonPathsLines(text, [["list"]])[0]).toBe(2);
  });

  it("pads one-line objects but not arrays, and leaves strings alone", () => {
    expect(formatJsonValue({ a: { b: 1 }, c: ["{x}"], d: {} })).toBe(
      '{ "a": { "b": 1 }, "c": ["{x}"], "d": {} }',
    );
  });
});

describe("getJsonPathLine", () => {
  const json = [
    "{",
    '  "moderate": [',
    "    {",
    '      "standardErrors": 0.5',
    "    },",
    '    { "relativeChange": 1, "requires": "a ] b" }',
    "  ],",
    '  "large": []',
    "}",
  ].join("\n");

  it.each([
    [[], 1],
    [["moderate"], 2],
    [["moderate", "0"], 3],
    [["moderate", "0", "standardErrors"], 4],
    [["moderate", "1", "requires"], 6],
    [["large"], 8],
  ])("finds %j on line %i", (path, line) => {
    expect(getJsonPathLine(json, path)).toBe(line);
  });

  it("lands on the deepest part of a path that exists", () => {
    expect(getJsonPathLine(json, ["moderate", "0", "missing"])).toBe(3);
    expect(getJsonPathLine(json, ["large", "0"])).toBe(8);
    expect(getJsonPathLine(json, ["nope"])).toBe(1);
  });

  it("finds a value however the text is laid out", () => {
    expect(getJsonPathLine('\n\n{"a":{"b":[1,\n2]}}', ["a", "b", "1"])).toBe(4);
  });

  it("gives up on text that isn't JSON", () => {
    expect(getJsonPathLine('{ "a": ', ["a"])).toBeNull();
  });
});

const nested = JSON.stringify(
  { a: 1, b: { c: [{ d: 2 }, { d: 3 }], e: "x" }, f: true },
  null,
  2,
);
const nestedLines = nested.split("\n");
const lineOf = (text: string) =>
  nestedLines.findIndex((l) => l.includes(text)) + 1;

describe("getJsonLinePath", () => {
  it("names the member or item a line starts", () => {
    expect(getJsonLinePath(nested, 1)).toEqual([]);
    expect(getJsonLinePath(nested, lineOf('"a"'))).toEqual(["a"]);
    expect(getJsonLinePath(nested, lineOf('"c"'))).toEqual(["b", "c"]);
    expect(getJsonLinePath(nested, lineOf('"d": 3'))).toEqual([
      "b",
      "c",
      "1",
      "d",
    ]);
    expect(getJsonLinePath(nested, lineOf('"f"'))).toEqual(["f"]);
  });

  it("gives a closing line to the last value before it", () => {
    expect(getJsonLinePath(nested, lineOf('"e"') + 1)).toEqual(["b", "e"]);
  });

  it("finds the same place in a text laid out differently", () => {
    const sparse = JSON.stringify({ b: { c: [{ d: 2 }, { d: 3 }] } }, null, 2);
    const path = getJsonLinePath(nested, lineOf('"d": 3'));
    expect(path && getJsonPathLine(sparse, path)).toBe(
      sparse.split("\n").findIndex((l) => l.includes('"d": 3')) + 1,
    );
  });

  it("goes by the column on a line that holds several values", () => {
    const oneLine = '{"a":1,"b":{"c":2}}';
    expect(getJsonLinePath(oneLine, 1, 0)).toEqual([]);
    expect(getJsonLinePath(oneLine, 1, oneLine.indexOf('"b"'))).toEqual(["b"]);
    expect(getJsonLinePath(oneLine, 1)).toEqual(["b", "c"]);
  });

  it("is null for text that isn't JSON", () => {
    expect(getJsonLinePath("{ nope", 1)).toBeNull();
  });
});

describe("getJsonPathsLines", () => {
  it("covers each value from its first line to its last", () => {
    expect(getJsonPathsLines(nested, [["a"]])).toEqual([lineOf('"a"')]);
    // "c": [ ... ] runs to its closing bracket, and no further.
    expect(getJsonPathsLines(nested, [["b", "c"]])).toEqual(
      Array.from(
        { length: lineOf('"e"') - lineOf('"c"') },
        (_, i) => lineOf('"c"') + i,
      ),
    );
  });

  it("marks nothing in text nested too deep to walk", () => {
    const deep = '{"a":'.repeat(100_000) + "1" + "}".repeat(100_000);
    expect(getJsonPathsLines(deep, [["a"]])).toEqual([]);
  });

  it("merges several paths, and skips ones that aren't there", () => {
    expect(getJsonPathsLines(nested, [["f"], ["a"], ["nope"]])).toEqual([
      lineOf('"a"'),
      lineOf('"f"'),
    ]);
  });

  it("is every line for the root, and none for bad JSON", () => {
    expect(getJsonPathsLines(nested, [[]])).toEqual(
      nestedLines.map((_, i) => i + 1),
    );
    expect(getJsonPathsLines("{ nope", [["a"]])).toEqual([]);
  });
});
