import { parseRemoteGroupCsv } from "@growthbook/remote-saved-groups-csv-parser";
import {
  importStatusForQuery,
  assertWarehouseImportSlotFree,
  MAX_RUNNING_WAREHOUSE_IMPORTS,
  MAX_RUNNING_WAREHOUSE_IMPORTS_PER_ORG,
  streamMembersCsv,
  toMembersCsv,
  toSavedGroupWarehouseImportResponse,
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

async function* chunks(...rowChunks: Record<string, unknown>[][]) {
  yield* rowChunks;
}

async function readCsv(source: AsyncIterable<Uint8Array>) {
  const parts: Uint8Array[] = [];
  for await (const part of source) parts.push(part);
  return Buffer.concat(parts).toString();
}

describe("streamMembersCsv", () => {
  it("writes the same CSV as toMembersCsv across chunks, and counts what it wrote", async () => {
    const written = { members: 0, bytes: 0 };
    const csv = await readCsv(
      streamMembersCsv(
        chunks(
          [{ unit_id: "a" }, { unit_id: "with,comma" }],
          [],
          [{ unit_id: 3 }],
        ),
        "user_id",
        written,
        10,
      ),
    );
    expect(csv).toBe(toMembersCsv(["a", "with,comma", 3], "user_id"));
    expect(written).toEqual({ members: 3, bytes: Buffer.byteLength(csv) });
    const { result } = await parseIds(csv, "user_id");
    expect(result).toEqual({ type: "valid", idCount: 3 });
  });

  it("fails when there are no members", async () => {
    await expect(
      readCsv(streamMembersCsv(chunks([]), "id", { members: 0, bytes: 0 }, 10)),
    ).rejects.toThrow("no members");
  });

  it("fails on an id longer than the limit", async () => {
    await expect(
      readCsv(
        streamMembersCsv(
          chunks([{ unit_id: "x".repeat(256) }]),
          "id",
          {
            members: 0,
            bytes: 0,
          },
          10,
        ),
      ),
    ).rejects.toThrow("longer than 255");
  });

  it("fails on a row with no unit_id instead of writing it", async () => {
    await expect(
      readCsv(
        streamMembersCsv(
          chunks([{ unit_id: "a" }, { other: "b" }]),
          "id",
          { members: 0, bytes: 0 },
          10,
        ),
      ),
    ).rejects.toThrow("no unit_id");
  });

  it("fails past the member cap it was given, before writing those rows", async () => {
    const written = { members: 0, bytes: 0 };
    await expect(
      readCsv(
        streamMembersCsv(
          chunks([{ unit_id: "a" }, { unit_id: "b" }]),
          "id",
          written,
          1,
        ),
      ),
    ).rejects.toThrow("more than 1 member");
    expect(written.bytes).toBe(Buffer.byteLength('"id"\n'));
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
    const running = Array.from(
      { length: MAX_RUNNING_WAREHOUSE_IMPORTS },
      (_, i) => withWarehouseImportSlot(`org_${i}`, () => done),
    );

    await expect(
      withWarehouseImportSlot("org_new", async () => "extra"),
    ).rejects.toThrow("Too many warehouse imports are running right now");
    expect(() => assertWarehouseImportSlotFree("org_new")).toThrow(
      expect.objectContaining({ status: 429 }),
    );

    finish();
    await Promise.all(running);
    await expect(
      withWarehouseImportSlot("org_0", () =>
        Promise.reject(new Error("query failed")),
      ),
    ).rejects.toThrow("query failed");
    // A failed import gave its slot back too.
    await expect(
      withWarehouseImportSlot("org_0", async () => "next"),
    ).resolves.toBe("next");
  });

  it("refuses an organization past its own limit while others still start", async () => {
    let finish = () => {};
    const done = new Promise<void>((resolve) => (finish = resolve));
    const running = Array.from(
      { length: MAX_RUNNING_WAREHOUSE_IMPORTS_PER_ORG },
      () => withWarehouseImportSlot("org_busy", () => done),
    );

    expect(() => assertWarehouseImportSlotFree("org_busy")).toThrow(
      "Your organization already has",
    );
    await expect(
      withWarehouseImportSlot("org_other", async () => "ok"),
    ).resolves.toBe("ok");

    finish();
    await Promise.all(running);
    expect(() => assertWarehouseImportSlotFree("org_busy")).not.toThrow();
  });
});

describe("toSavedGroupWarehouseImportResponse", () => {
  it("returns only the listed fields, never the staging path or queries", () => {
    const response = toSavedGroupWarehouseImportResponse({
      id: "sgwimp_1",
      organization: "org_1",
      dateCreated: new Date("2026-01-01"),
      dateUpdated: new Date("2026-01-02"),
      savedGroupId: "grp_1",
      createdBy: "u_1",
      source: {
        type: "population",
        populationId: "pop_1",
        unit: "user_id",
        dateRange: {
          predefined: "last30Days",
          lookbackValue: null,
          lookbackUnit: null,
          startDate: null,
          endDate: null,
        },
        dateStart: "2025-12-02",
        dateEnd: "2026-01-01",
        populationSnapshot: [],
      },
      stagingKey: "org_1/remote-saved-groups/grp_1/staging/abc.csv",
      fileName: "Buyers.csv",
      queries: [{ query: "qry_1", status: "succeeded", name: "members" }],
      runStarted: new Date("2026-01-01"),
      status: "success",
      heartbeat: new Date("2026-01-01"),
      error: null,
      memberCount: 2,
      uploadVersion: 3,
    });
    expect(Object.keys(response).sort()).toEqual([
      "createdBy",
      "dateCreated",
      "error",
      "fileName",
      "id",
      "memberCount",
      "savedGroupId",
      "source",
      "status",
      "uploadVersion",
    ]);
    expect(response.source).not.toHaveProperty("populationSnapshot");
  });
});
