import { describe, expect, it } from "vitest";
import { CreateFactMetricFormProps } from "@/services/metrics";
import {
  comparableFormValues,
  getMetricChanges,
  pathsChanged,
} from "./metricChanges";

const base = {
  name: "Revenue",
  description: "",
  tags: [],
  projects: [],
  owner: "u1",
  metricType: "ratio",
  datasource: "ds",
  numerator: { factTableId: "ft1", column: "value", rowFilters: [] },
  denominator: { factTableId: "ft2", column: "$$count", rowFilters: [] },
  quantileSettings: null,
  funnelSettings: null,
  compoundSettings: null,
  windowSettings: {
    type: "",
    windowValue: 3,
    windowUnit: "days",
    delayValue: 0,
    delayUnit: "hours",
  },
  metricAutoSlices: [],
  inverse: false,
  minSampleSize: 150,
} as unknown as CreateFactMetricFormProps;

const ids = (after: Partial<CreateFactMetricFormProps>) =>
  getMetricChanges(base, { ...base, ...after }).map((c) => c.id);

describe("getMetricChanges", () => {
  it("lists nothing for the same values", () => {
    expect(ids({})).toEqual([]);
  });

  it("splits a ratio's sides", () => {
    expect(
      ids({ denominator: { ...base.denominator!, column: "value" } }),
    ).toEqual(["denominator"]);
  });

  it("folds the definition into a type change", () => {
    expect(
      ids({
        metricType: "mean",
        denominator: null,
        numerator: { ...base.numerator, column: "other" },
      }),
    ).toEqual(["type"]);
  });

  it("puts the delay under advanced settings, not the window", () => {
    expect(
      ids({ windowSettings: { ...base.windowSettings, delayValue: 2 } }),
    ).toEqual(["advanced"]);
    expect(
      ids({ windowSettings: { ...base.windowSettings, windowValue: 5 } }),
    ).toEqual(["window"]);
  });

  it("counts unlisted fields as advanced settings", () => {
    expect(ids({ inverse: true, minSampleSize: 10 })).toEqual(["advanced"]);
  });

  it("treats empty and missing values as the same", () => {
    expect(ids({ description: undefined, tags: undefined })).toEqual([]);
  });
});

describe("comparableFormValues", () => {
  it("drops unfilled inline-filter prompts", () => {
    const prompt = { operator: "=", column: "country", values: [""] };
    const withPrompt = {
      ...base,
      numerator: { ...base.numerator, rowFilters: [prompt] },
    } as unknown as CreateFactMetricFormProps;
    expect(
      pathsChanged(base, comparableFormValues(withPrompt), [
        "numerator.rowFilters",
      ]),
    ).toBe(false);
  });
});
