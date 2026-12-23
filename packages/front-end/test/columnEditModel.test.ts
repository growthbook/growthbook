import { ColumnInterface } from "shared/types/fact-table";
import {
  getColumnEligibility,
  getColumnRole,
  getSecondaryFilterColumnOptions,
  prepareColumnUpdate,
  toConditionalInlineFilters,
} from "@/services/columnEditModel";

const column = (c: Partial<ColumnInterface>) =>
  ({
    column: "country",
    datatype: "string",
    deleted: false,
    ...c,
  }) as ColumnInterface;

// The user_id identifier type points at a column named `uid`
const factTable = (columns: ColumnInterface[]) => ({
  userIdTypes: ["user_id"],
  userIdColumns: { user_id: "uid" },
  timestampColumn: "event_time",
  columns,
});

describe("getColumnRole", () => {
  it("reads roles from the mappings, not column names", () => {
    const table = factTable([]);
    expect(getColumnRole(table, "uid")).toBe("identifier");
    expect(getColumnRole(table, "user_id")).toBe(null);
    expect(getColumnRole(table, "event_time")).toBe("timestamp");
    expect(getColumnRole(table, "timestamp")).toBe(null);
  });
});

describe("getColumnEligibility", () => {
  it("never offers filtering or Auto Slice on a mapped column", () => {
    const uid = column({ column: "uid" });
    expect(getColumnEligibility(factTable([uid]), uid)).toEqual({
      canAlwaysInlineFilter: false,
      canAutoSlice: false,
      canHaveTopValues: false,
    });
  });

  it("judges a column that isn't saved yet", () => {
    expect(getColumnEligibility(factTable([]), column({}))).toEqual({
      canAlwaysInlineFilter: true,
      canAutoSlice: true,
      canHaveTopValues: true,
    });
    expect(
      getColumnEligibility(factTable([]), column({ datatype: "number" })),
    ).toEqual({
      canAlwaysInlineFilter: false,
      canAutoSlice: false,
      canHaveTopValues: false,
    });
    expect(
      getColumnEligibility(factTable([]), column({ datatype: "json" }))
        .canHaveTopValues,
    ).toBe(true);
  });
});

describe("prepareColumnUpdate", () => {
  it("sends a display name only when the edit changes it", () => {
    const country = column({ name: "Country" });
    const table = factTable([country]);
    // A stale name from an open dialog would undo a teammate's rename
    expect(
      prepareColumnUpdate(table, country, { autoSlices: ["US"] }).data,
    ).not.toHaveProperty("name");
    expect(
      prepareColumnUpdate(table, country, { name: "Nation" }).data.name,
    ).toBe("Nation");
  });

  it("clears value mappings when filtering is turned off", () => {
    const country = column({ alwaysInlineFilter: true });
    expect(
      prepareColumnUpdate(factTable([country]), country, {
        alwaysInlineFilter: false,
      }).data,
    ).toEqual({ alwaysInlineFilter: false, conditionalInlineFilters: {} });
  });

  it("drops filtering and Auto Slice on an identifier", () => {
    const uid = column({ column: "uid" });
    expect(
      prepareColumnUpdate(factTable([uid]), uid, {
        alwaysInlineFilter: true,
        isAutoSliceColumn: true,
      }),
    ).toEqual({
      data: {
        alwaysInlineFilter: false,
        conditionalInlineFilters: {},
        isAutoSliceColumn: false,
      },
      loadTopValues: false,
    });
  });

  it("turns off filtering and Auto Slice when a retype no longer supports them", () => {
    const country = column({
      alwaysInlineFilter: true,
      isAutoSliceColumn: true,
    });
    expect(
      prepareColumnUpdate(factTable([country]), country, { datatype: "number" })
        .data,
    ).toEqual({
      datatype: "number",
      alwaysInlineFilter: false,
      conditionalInlineFilters: {},
      isAutoSliceColumn: false,
    });
  });

  it("drops filtering on a retype to boolean, which the server rejects", () => {
    const country = column({ alwaysInlineFilter: true });
    expect(
      prepareColumnUpdate(factTable([country]), country, {
        datatype: "boolean",
        alwaysInlineFilter: true,
      }).data.alwaysInlineFilter,
    ).toBe(false);
  });

  it("never turns Auto Slice on for a retype the modal didn't ask for", () => {
    // Without the metric-slices feature the modal leaves it out, and the server would reject it
    const country = column({ isAutoSliceColumn: true });
    expect(
      prepareColumnUpdate(factTable([country]), country, {
        datatype: "boolean",
      }).data,
    ).toEqual({ datatype: "boolean" });
  });

  it("reloads top values for a boolean Auto Slice retyped to string", () => {
    const flag = column({
      column: "flag",
      datatype: "boolean",
      isAutoSliceColumn: true,
      autoSlices: ["true", "false"],
    });
    expect(
      prepareColumnUpdate(factTable([flag]), flag, {
        datatype: "string",
        isAutoSliceColumn: true,
        autoSlices: [],
      }).loadTopValues,
    ).toBe(true);
  });

  it("loads top values only for a new string Auto Slice without levels", () => {
    const country = column({});
    const flag = column({ column: "flag", datatype: "boolean" });
    const table = factTable([country, flag]);
    expect(
      prepareColumnUpdate(table, country, { isAutoSliceColumn: true })
        .loadTopValues,
    ).toBe(true);
    expect(
      prepareColumnUpdate(table, country, {
        isAutoSliceColumn: true,
        autoSlices: ["US"],
      }).loadTopValues,
    ).toBe(false);
    const boolean = prepareColumnUpdate(table, flag, {
      isAutoSliceColumn: true,
      autoSlices: [],
    });
    expect(boolean.loadTopValues).toBe(false);
    expect(boolean.data.autoSlices).toEqual(["true", "false"]);
  });

  it("never loads top values for a column that turns them off", () => {
    const country = column({});
    const ip = column({ column: "ip", disableTopValues: true });
    const table = factTable([country, ip]);
    expect(
      prepareColumnUpdate(table, country, {
        isAutoSliceColumn: true,
        disableTopValues: true,
      }).loadTopValues,
    ).toBe(false);
    expect(
      prepareColumnUpdate(table, ip, { isAutoSliceColumn: true }).loadTopValues,
    ).toBe(false);
  });
});

describe("toConditionalInlineFilters", () => {
  it("keeps only complete mappings", () => {
    expect(
      toConditionalInlineFilters([
        { value: "purchase", column: "currency" },
        { value: "view", column: "" },
        { value: "", column: "page" },
      ]),
    ).toEqual({ purchase: "currency" });
  });
});

describe("getSecondaryFilterColumnOptions", () => {
  it("offers other filterable columns and string JSON fields", () => {
    const table = factTable([
      column({ column: "event" }),
      column({ column: "country", name: "Country" }),
      column({ column: "uid" }),
      column({ column: "amount", datatype: "number" }),
      column({ column: "old", deleted: true }),
      column({
        column: "props",
        datatype: "json",
        jsonFields: {
          plan: { datatype: "string" },
          price: { datatype: "number" },
        },
      }),
    ]);
    expect(getSecondaryFilterColumnOptions(table, "event")).toEqual([
      { label: "Country", value: "country" },
      { label: "props.plan", value: "props.plan" },
    ]);
  });
});
