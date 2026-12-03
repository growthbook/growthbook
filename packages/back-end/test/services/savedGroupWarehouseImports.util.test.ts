import { parseRemoteGroupCsv } from "@growthbook/remote-saved-groups-csv-parser";
import {
  importStatusForQuery,
  assertWarehouseImportSlotFree,
  MAX_RUNNING_WAREHOUSE_IMPORTS,
  toMembersCsv,
  withWarehouseImportSlot,
} from "back-end/src/services/savedGroupWarehouseImports.util";

async function parseIds(csv: string, attributeKey: string, numeric = false) {
  const ids: string[] = [];
  const result = await parseRemoteGroupCsv([Buffer.from(csv)], {
    attributeKey,
    numeric,
    onId: (id) => ids.push(id),
  });
  return { result, ids };
}

describe("toMembersCsv", () => {
  it("writes a quoted header line, then one quoted id per line", () => {
    expect(toMembersCsv(["a", "b"], "user_id")).toBe('"user_id"\n"a"\n"b"\n');
  });

  it("round-trips an attribute name containing a comma through the upload parser", async () => {
    const { result, ids } = await parseIds(toMembersCsv(["x"], "a,b"), "a,b");
    expect(result).toEqual({ type: "valid", idCount: 1 });
    expect(ids).toEqual(["x"]);
  });

  it("round-trips ids with commas, quotes and the attribute's own name through the upload parser", async () => {
    const memberIds = ["plain", "with,comma", 'with "quotes"', "user_id"];
    const { result, ids } = await parseIds(
      toMembersCsv(memberIds, "user_id"),
      "user_id",
    );
    expect(result).toEqual({ type: "valid", idCount: 4 });
    expect(ids).toEqual(memberIds);
  });

  it("writes numeric ids that a number attribute accepts", async () => {
    const { result } = await parseIds(
      toMembersCsv([1, 22, 333], "id"),
      "id",
      true,
    );
    expect(result).toEqual({ type: "valid", idCount: 3 });
  });
});

describe("importStatusForQuery", () => {
  it.each([
    ["queued", "running"],
    ["running", "running"],
    ["succeeded", "success"],
    ["failed", "error"],
    ["partially-succeeded", "error"],
  ] as const)("maps %s to %s", (queryStatus, importStatus) => {
    expect(importStatusForQuery(queryStatus)).toBe(importStatus);
  });
});

describe("withWarehouseImportSlot", () => {
  it("refuses an import past the limit and frees slots when imports end", async () => {
    let finish = () => {};
    const done = new Promise<void>((resolve) => (finish = resolve));
    const running = Array.from({ length: MAX_RUNNING_WAREHOUSE_IMPORTS }, () =>
      withWarehouseImportSlot(() => done),
    );

    await expect(withWarehouseImportSlot(async () => "extra")).rejects.toThrow(
      "Too many warehouse imports are running right now",
    );
    expect(() => assertWarehouseImportSlotFree()).toThrow(
      expect.objectContaining({ status: 429 }),
    );

    finish();
    await Promise.all(running);
    await expect(
      withWarehouseImportSlot(() => Promise.reject(new Error("query failed"))),
    ).rejects.toThrow("query failed");
    // A failed import gave its slot back too.
    await expect(withWarehouseImportSlot(async () => "next")).resolves.toBe(
      "next",
    );
  });
});
