import { parseRemoteGroupCsv } from "@growthbook/remote-saved-groups-csv-parser";
import {
  importStatusForQuery,
  MAX_RUNNING_WAREHOUSE_IMPORTS,
  reserveWarehouseImportSlot,
  toMembersCsv,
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

describe("reserveWarehouseImportSlot", () => {
  it("refuses an import past the limit and frees a slot once", () => {
    const release: Array<() => void> = [];
    try {
      for (let i = 0; i < MAX_RUNNING_WAREHOUSE_IMPORTS; i++) {
        release.push(reserveWarehouseImportSlot());
      }

      expect(() => reserveWarehouseImportSlot()).toThrow(
        expect.objectContaining({ status: 429 }),
      );
      release[0]();
      // A second release from the same reservation does not free another slot.
      release[0]();
      const next = reserveWarehouseImportSlot();
      next();
    } finally {
      release.forEach((giveBack) => giveBack());
    }
  });
});
