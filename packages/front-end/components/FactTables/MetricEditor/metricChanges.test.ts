import { describe, expect, it } from "vitest";
import { CreateFactMetricFormProps } from "@/services/metrics";
import {
  comparableFormValues,
  fieldChanged,
  getMetricChanges,
  pathsChanged,
  rebaseDraft,
  restorePaths,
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

  it("puts back the window a type change reset when it's discarded", () => {
    const retention = {
      ...base,
      metricType: "retention",
      windowSettings: { ...base.windowSettings, delayValue: 2 },
    } as CreateFactMetricFormProps;
    const count = {
      ...retention,
      metricType: "mean",
      denominator: null,
      windowSettings: { ...base.windowSettings, delayValue: 0 },
    } as CreateFactMetricFormProps;
    const [type] = getMetricChanges(retention, count);
    expect(restorePaths(count, retention, type.paths)).toEqual(retention);
  });

  it("folds window and capping edits into a type change", () => {
    expect(
      ids({
        metricType: "mean",
        denominator: null,
        windowSettings: { ...base.windowSettings, windowValue: 5 },
        cappingSettings: { type: "absolute", value: 10 },
      } as Partial<CreateFactMetricFormProps>),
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

  it("ignores settings of a type switched away from", () => {
    expect(
      ids({
        funnelSettings: { steps: [] },
        quantileSettings: { type: "event", quantile: 0.5, ignoreZeros: false },
      } as Partial<CreateFactMetricFormProps>),
    ).toEqual([]);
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

describe("fieldChanged", () => {
  it("marks only the type after a type change", () => {
    const after = {
      ...base,
      metricType: "mean",
      denominator: null,
    } as CreateFactMetricFormProps;
    expect(fieldChanged(base, after, ["metricType"])).toBe(true);
    expect(fieldChanged(base, after, ["denominator.column"])).toBe(false);
    expect(fieldChanged(base, { ...after, inverse: true }, ["inverse"])).toBe(
      true,
    );
  });
});

describe("rebaseDraft", () => {
  it("keeps the draft's edits and the saved metric's newer ones", () => {
    const draft = { ...base, description: "Mine", minSampleSize: 200 };
    const current = { ...base, name: "Renamed", tags: ["new"] };
    expect(rebaseDraft(base, draft, current)).toEqual({
      ...current,
      description: "Mine",
      minSampleSize: 200,
    });
  });

  it("keeps a newer change to another field in the same section", () => {
    const draft = { ...base, minSampleSize: 200 };
    const current = { ...base, inverse: true };
    expect(rebaseDraft(base, draft, current)).toEqual({
      ...current,
      minSampleSize: 200,
    });
  });

  it("carries an edited setting whole", () => {
    const capped = {
      ...base,
      cappingSettings: { type: "percentile" as const, value: 0.99 },
    };
    const draft = {
      ...capped,
      cappingSettings: { type: "percentile" as const, value: 0.95 },
    };
    const current = {
      ...capped,
      cappingSettings: { type: "absolute" as const, value: 100 },
    };
    expect(rebaseDraft(capped, draft, current)).toEqual(draft);
  });

  it("keeps a newer window under a draft's type change", () => {
    const draft = {
      ...base,
      metricType: "mean",
      denominator: null,
    } as CreateFactMetricFormProps;
    const current = {
      ...base,
      windowSettings: { ...base.windowSettings, windowValue: 7 },
    };
    expect(rebaseDraft(base, draft, current)).toEqual({
      ...current,
      metricType: "mean",
      denominator: null,
    });
  });

  it("carries the draft's whole definition, data source included", () => {
    const denominator = { ...base.denominator!, factTableId: "ft3" };
    const draft = { ...base, denominator };
    const current = {
      ...base,
      datasource: "ds2",
      numerator: { ...base.numerator, factTableId: "ft9" },
    };
    expect(rebaseDraft(base, draft, current)).toEqual(draft);
  });

  it("carries edited auto slices alone on the same fact table", () => {
    const draft = { ...base, metricAutoSlices: ["country"] };
    const current = {
      ...base,
      numerator: { ...base.numerator, column: "amount" },
    };
    expect(rebaseDraft(base, draft, current)).toEqual({
      ...current,
      metricAutoSlices: ["country"],
    });
  });

  it("drops edited auto slices once their fact table has changed", () => {
    const draft = { ...base, metricAutoSlices: ["country"] };
    const current = {
      ...base,
      numerator: { ...base.numerator, factTableId: "ft9" },
    };
    expect(rebaseDraft(base, draft, current)).toEqual(current);
  });

  it("keeps the auto slices with the definition they were chosen for", () => {
    const denominator = { ...base.denominator!, factTableId: "ft3" };
    const draft = { ...base, denominator };
    const current = {
      ...base,
      numerator: { ...base.numerator, factTableId: "ft9" },
      metricAutoSlices: ["country"],
    };
    expect(rebaseDraft(base, draft, current)).toEqual(draft);
  });
});
