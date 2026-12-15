import { parseRemoteGroupCsv } from "@growthbook/remote-saved-groups-csv-parser";
import {
  importStatusForQuery,
  streamMembersCsv,
  toSavedGroupWarehouseImportResponse,
  untilEnded,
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

async function* chunks(...rowChunks: Record<string, unknown>[][]) {
  yield* rowChunks;
}

async function readCsv(source: AsyncIterable<Uint8Array>) {
  const parts: Uint8Array[] = [];
  for await (const part of source) parts.push(part);
  return Buffer.concat(parts).toString();
}

// The CSV an import writes for these ids, in one chunk.
function membersCsv(ids: unknown[], attributeKey: string) {
  return readCsv(
    streamMembersCsv(
      chunks(ids.map((unit_id) => ({ unit_id }))),
      attributeKey,
      { members: 0, bytes: 0 },
      ids.length,
    ),
  );
}

describe("the members CSV", () => {
  it("writes a quoted header line, then one quoted id per line", async () => {
    expect(await membersCsv(["a", "b"], "user_id")).toBe(
      '"user_id"\n"a"\n"b"\n',
    );
  });

  it("round-trips an attribute name containing a comma through the upload parser", async () => {
    const { result, ids } = await parseIds(
      await membersCsv(["x"], "a,b"),
      "a,b",
    );
    expect(result).toEqual({ type: "valid", idCount: 1 });
    expect(ids).toEqual(["x"]);
  });

  it("round-trips ids with commas, quotes and the attribute's own name through the upload parser", async () => {
    const memberIds = ["plain", "with,comma", 'with "quotes"', "user_id"];
    const { result, ids } = await parseIds(
      await membersCsv(memberIds, "user_id"),
      "user_id",
    );
    expect(result).toEqual({ type: "valid", idCount: 4 });
    expect(ids).toEqual(memberIds);
  });

  it("writes numeric ids that a number attribute accepts", async () => {
    const { result } = await parseIds(
      await membersCsv([1, 22, 333], "id"),
      "id",
      true,
    );
    expect(result).toEqual({ type: "valid", idCount: 3 });
  });
});

describe("streamMembersCsv", () => {
  it("writes one line per id across chunks, and counts what it wrote", async () => {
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
    expect(csv).toBe('"user_id"\n"a"\n"with,comma"\n"3"\n');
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
      "runStarted",
      "savedGroupId",
      "source",
      "status",
      "uploadVersion",
    ]);
    expect(response.source).not.toHaveProperty("populationSnapshot");
  });
});

describe("untilEnded", () => {
  it("stops reading once the import has ended, and ends the stream", async () => {
    let ended = false;
    const read: number[] = [];
    let finished = false;
    async function* rows() {
      try {
        for (let i = 1; i <= 3; i++) {
          read.push(i);
          yield [{ unit_id: i }];
        }
        return undefined;
      } finally {
        finished = true;
      }
    }

    const iter = untilEnded(rows(), () => ended);
    expect((await iter.next()).value).toEqual([{ unit_id: 1 }]);
    ended = true;

    await expect(iter.next()).rejects.toThrow(
      "The warehouse import stopped before it finished.",
    );
    expect(read).toEqual([1, 2]);
    expect(finished).toBe(true);
  });
});
