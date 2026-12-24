import {
  formatNumericLikeForDisplay,
  parseEnvInt,
  parseEnvIntMap,
  parseIntWithDefault,
  parseIntWithDefaultCapped,
  parseOptionalInt,
  pValueFormatter,
} from "../../src/util/numbers";

describe("pValueFormatter", () => {
  it("collapses values below the display precision", () => {
    expect(pValueFormatter(0.0004)).toBe("<0.001");
    expect(pValueFormatter(0.0004, 4)).toBe("0.0004");
  });

  it("rounds to the requested precision", () => {
    expect(pValueFormatter(0.042)).toBe("0.042");
    expect(pValueFormatter(0.04249, 3)).toBe("0.042");
  });

  it("returns an empty string for non-numbers", () => {
    expect(pValueFormatter(undefined as unknown as number)).toBe("");
  });
});

describe("formatNumericLikeForDisplay", () => {
  it("formats finite numbers like Number#toLocaleString", () => {
    const n = 1234567.89;
    expect(formatNumericLikeForDisplay(n)).toBe(n.toLocaleString());
  });

  it("formats numeric strings after trim like the parsed number", () => {
    expect(formatNumericLikeForDisplay("  42  ")).toBe((42).toLocaleString());
    expect(formatNumericLikeForDisplay("3.5")).toBe((3.5).toLocaleString());
  });

  it("returns non-numeric strings unchanged", () => {
    expect(formatNumericLikeForDisplay("abc")).toBe("abc");
    expect(formatNumericLikeForDisplay("12px")).toBe("12px");
  });

  it("keeps every significant digit", () => {
    const point = (0.5).toLocaleString().charAt(1);
    expect(formatNumericLikeForDisplay(0.00042)).toBe(`0${point}00042`);
    expect(formatNumericLikeForDisplay("0.00042")).toBe(`0${point}00042`);
    expect(formatNumericLikeForDisplay(123.456789)).toBe(`123${point}456789`);
    expect(formatNumericLikeForDisplay(0.30000000000000004)).toBe(
      `0${point}30000000000000004`,
    );
    expect(formatNumericLikeForDisplay(1e-20)).toBe(
      `0${point}${"0".repeat(19)}1`,
    );
    expect(formatNumericLikeForDisplay(1e-21)).toBe(
      `0${point}${"0".repeat(20)}1`,
    );
    expect(formatNumericLikeForDisplay("1e-21")).toBe(
      `0${point}${"0".repeat(20)}1`,
    );
    expect(formatNumericLikeForDisplay(1.2345678901234568e-15)).toBe(
      `0${point}${"0".repeat(14)}12345678901234568`,
    );
  });

  it("returns strings that do not round-trip through Number unchanged", () => {
    expect(formatNumericLikeForDisplay("02139")).toBe("02139");
    expect(formatNumericLikeForDisplay("12345678901234567890")).toBe(
      "12345678901234567890",
    );
    expect(formatNumericLikeForDisplay("1e3")).toBe("1e3");
  });

  it("preserves blank string whitespace when trim is empty", () => {
    expect(formatNumericLikeForDisplay("   ")).toBe("   ");
  });

  it("treats null and undefined as empty", () => {
    expect(formatNumericLikeForDisplay(null)).toBe("");
    expect(formatNumericLikeForDisplay(undefined)).toBe("");
  });

  it("formats booleans as words", () => {
    expect(formatNumericLikeForDisplay(true)).toBe("true");
    expect(formatNumericLikeForDisplay(false)).toBe("false");
  });

  it("formats bigint as decimal string", () => {
    expect(formatNumericLikeForDisplay(9007199254740993n)).toBe(
      "9007199254740993",
    );
  });

  it("formats finite dates with toLocaleString", () => {
    const d = new Date(Date.UTC(2024, 0, 15, 12, 0, 0));
    expect(formatNumericLikeForDisplay(d)).toBe(d.toLocaleString());
  });

  it("returns empty string for invalid dates", () => {
    expect(formatNumericLikeForDisplay(new Date(Number.NaN))).toBe("");
  });

  it("JSON-stringifies plain objects and arrays", () => {
    expect(formatNumericLikeForDisplay({ a: 1 })).toBe('{"a":1}');
    expect(formatNumericLikeForDisplay([1, "x"])).toBe('[1,"x"]');
  });

  it("stringifies symbols", () => {
    expect(formatNumericLikeForDisplay(Symbol("s"))).toBe("Symbol(s)");
  });
});

describe("parseIntWithDefault", () => {
  it("returns fallback for undefined and null", () => {
    expect(parseIntWithDefault(undefined, 3600)).toBe(3600);
    expect(parseIntWithDefault(null, 99)).toBe(99);
  });

  it("returns fallback for empty or whitespace string", () => {
    expect(parseIntWithDefault("", 3600)).toBe(3600);
    expect(parseIntWithDefault("   ", 3600)).toBe(3600);
  });

  it("parses integer strings", () => {
    expect(parseIntWithDefault("0", 3600)).toBe(0);
    expect(parseIntWithDefault("3600", 0)).toBe(3600);
    expect(parseIntWithDefault("  42  ", 0)).toBe(42);
  });

  it("parses finite numbers", () => {
    expect(parseIntWithDefault(3600, 0)).toBe(3600);
    expect(parseIntWithDefault(0, 3600)).toBe(0);
  });

  it("returns fallback for NaN and non-numeric strings", () => {
    expect(parseIntWithDefault(NaN, 7)).toBe(7);
    expect(parseIntWithDefault("abc", 7)).toBe(7);
    expect(parseIntWithDefault({}, 7)).toBe(7);
  });

  it("truncates finite numbers toward zero", () => {
    expect(parseIntWithDefault(3.9, 0)).toBe(3);
    expect(parseIntWithDefault(-2.7, 0)).toBe(-2);
    expect(parseIntWithDefault(0.0000005, 0)).toBe(0);
  });

  it("truncates decimal strings and rejects junk (Number, not parseInt partial parse)", () => {
    expect(parseIntWithDefault("3.9", 0)).toBe(3);
    expect(parseIntWithDefault("123abc", 0)).toBe(0);
    expect(parseIntWithDefault("1e3", 0)).toBe(1000);
  });

  it("supports NaN as fallback for invalid-only signaling", () => {
    expect(Number.isNaN(parseIntWithDefault("x", NaN))).toBe(true);
    expect(Number.isNaN(parseIntWithDefault(undefined, NaN))).toBe(true);
  });
});

describe("parseOptionalInt", () => {
  it("returns undefined for missing, blank, or invalid input", () => {
    expect(parseOptionalInt(undefined)).toBeUndefined();
    expect(parseOptionalInt(null)).toBeUndefined();
    expect(parseOptionalInt("")).toBeUndefined();
    expect(parseOptionalInt("   ")).toBeUndefined();
    expect(parseOptionalInt("x")).toBeUndefined();
  });

  it("returns parsed integers including 0", () => {
    expect(parseOptionalInt("0")).toBe(0);
    expect(parseOptionalInt("60")).toBe(60);
    expect(parseOptionalInt(42)).toBe(42);
  });

  it("matches Number() semantics for strings (no parseInt partial parse)", () => {
    expect(parseOptionalInt("123abc")).toBeUndefined();
    expect(parseOptionalInt("1e3")).toBe(1000);
    expect(parseOptionalInt("3.9")).toBe(3);
  });

  it("truncates subnormals toward zero", () => {
    expect(parseOptionalInt(0.0000005)).toBe(0);
  });

  it("returns undefined for integers outside safe range", () => {
    expect(parseOptionalInt("9007199254740992")).toBeUndefined();
  });
});

describe("parseIntWithDefaultCapped", () => {
  it("parses then caps at max", () => {
    expect(parseIntWithDefaultCapped("200", 50, 100)).toBe(100);
    expect(parseIntWithDefaultCapped("30", 50, 100)).toBe(30);
    expect(parseIntWithDefaultCapped("bad", 50, 100)).toBe(50);
  });
});

describe("parseEnvInt", () => {
  beforeEach(() => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("returns default only when value is undefined", () => {
    expect(parseEnvInt(undefined, 42, { name: "TEST_VAR" })).toBe(42);
    expect(parseEnvInt("10", 42, { name: "TEST_VAR" })).toBe(10);
  });

  it("returns default for invalid or out-of-range values", () => {
    expect(parseEnvInt("x", 7, { name: "TEST_VAR" })).toBe(7);
    expect(parseEnvInt("5", 9, { min: 10, name: "TEST_VAR" })).toBe(9);
    expect(parseEnvInt("5", 9, { max: 3, name: "TEST_VAR" })).toBe(9);
  });

  it("warns when invalid", () => {
    jest.restoreAllMocks();
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    expect(parseEnvInt("nope", 100, { name: "MY_VAR" })).toBe(100);
    expect(warn).toHaveBeenCalledWith(
      'WARNING! Invalid value for MY_VAR: "nope". Falling back to default: 100',
    );
  });
});

describe("parseEnvIntMap", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("parses comma-separated name:integer pairs silently, last value winning", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    expect(parseEnvIntMap(undefined, { name: "MY_VAR" })).toEqual(new Map());
    expect(parseEnvIntMap("", { name: "MY_VAR" })).toEqual(new Map());
    expect(
      parseEnvIntMap(" key_a : 120 ,key_b:30,, key_a:90 ,", { name: "MY_VAR" }),
    ).toEqual(
      new Map([
        ["key_a", 90],
        ["key_b", 30],
      ]),
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("skips and warns about invalid, out-of-range or mis-separated entries", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    expect(
      parseEnvIntMap(
        "key_a:0,key_b,:5,key_c:x,key_d:7,key_e:1;key_f:2,key_g::3",
        {
          min: 1,
          name: "MY_VAR",
        },
      ),
    ).toEqual(new Map([["key_d", 7]]));
    expect(warn.mock.calls.map(([message]) => message)).toEqual([
      'WARNING! Invalid entry in MY_VAR: "key_a:0". Ignoring it.',
      'WARNING! Invalid entry in MY_VAR: "key_b". Ignoring it.',
      'WARNING! Invalid entry in MY_VAR: ":5". Ignoring it.',
      'WARNING! Invalid entry in MY_VAR: "key_c:x". Ignoring it.',
      'WARNING! Invalid entry in MY_VAR: "key_e:1;key_f:2". Ignoring it.',
      'WARNING! Invalid entry in MY_VAR: "key_g::3". Ignoring it.',
    ]);
  });
});
