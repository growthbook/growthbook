import { z } from "zod";
import { runApiHandler } from "back-end/src/util/handler";
import { DUPLICATE_KEY_ERROR_MESSAGE } from "back-end/src/util/mongo.util";
import { BulkImportPartialFailureError } from "back-end/src/util/errors";

const withId = z.strictObject({ type: z.literal("a"), id: z.string() });
const withoutId = z.strictObject({ type: z.literal("a"), title: z.string() });
const body = z.object({ blocks: z.array(z.union([withoutId, withId])) });

const parse = (value: unknown) =>
  runApiHandler({ params: {}, query: {}, body: value }, { body }, async () => ({
    ok: true,
  }));

describe("runApiHandler validation errors", () => {
  it("names the offending key instead of reporting 'Invalid input'", async () => {
    const res = await parse({
      blocks: [{ type: "a", title: "t", organization: "org_1" }],
    });

    expect(res.status).toBe(400);
    const message = (res.body as { message: string }).message;
    // Previously the whole message was the union's own "[blocks.0] Invalid
    // input", which says nothing a caller can act on.
    expect(message).toContain('[blocks.0] Unrecognized key: "organization"');
    expect(message).not.toBe("Request body: [blocks.0] Invalid input");
  });

  it("keeps the path prefix of the union that failed", async () => {
    const res = await parse({
      blocks: [{ type: "a", title: "t" }, { type: "a" }],
    });

    const message = (res.body as { message: string }).message;
    expect(message).toContain("[blocks.1.title]");
  });

  it("reports non-union issues unchanged", async () => {
    const res = await parse({ blocks: "nope" });

    expect((res.body as { message: string }).message).toBe(
      "Request body: [blocks] Invalid input: expected array, received string",
    );
  });

  it("passes a valid body through to the handler", async () => {
    const res = await parse({ blocks: [{ type: "a", title: "t" }] });

    expect(res.status).toBe(200);
  });

  it("reports only the branch the value matched deepest, not every branch", async () => {
    // A new block, wrong only in a nested field. The other branches complain
    // about the ids a new block is not supposed to have — following those would
    // send a caller to invent one.
    const nested = z.object({ dateRange: z.enum(["last30Days"]) });
    const create = z.strictObject({ type: z.literal("b"), config: nested });
    const saved = z.strictObject({
      type: z.literal("b"),
      id: z.string(),
      uid: z.string(),
      config: nested,
    });
    const schema = z.object({ blocks: z.array(z.union([create, saved])) });

    const res = await runApiHandler(
      {
        params: {},
        query: {},
        body: { blocks: [{ type: "b", config: { dateRange: "last6Months" } }] },
      },
      { body: schema },
      async () => ({ ok: true }),
    );

    const message = (res.body as { message: string }).message;
    expect(message).toContain("[blocks.0.config.dateRange]");
    expect(message).not.toContain("blocks.0.id");
    expect(message).not.toContain("blocks.0.uid");
  });
});

describe("runApiHandler duplicate-key errors", () => {
  it("returns a neutral message instead of the database error", async () => {
    const res = await runApiHandler(
      { params: {}, query: {}, body: {} },
      {},
      async () => {
        throw Object.assign(
          new Error(
            'E11000 duplicate key error collection: db.items index: id_1 dup key: { id: "x" }',
          ),
          { code: 11000 },
        );
      },
    );

    expect(res.status).toBe(400);
    expect((res.body as { message: string }).message).toBe(
      DUPLICATE_KEY_ERROR_MESSAGE,
    );
  });

  it("keeps a typed error's structured fields when it wraps one", async () => {
    const res = await runApiHandler(
      { params: {}, query: {}, body: {} },
      {},
      async () => {
        throw new BulkImportPartialFailureError(
          "E11000 duplicate key error collection: db.items index: id_1",
          { factTablesAdded: 1 },
          [{ id: "x", message: "failed" }],
        );
      },
    );

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      message: DUPLICATE_KEY_ERROR_MESSAGE,
      factTablesAdded: 1,
      errors: [{ id: "x", message: "failed" }],
    });
  });

  it("passes other errors through unchanged", async () => {
    const res = await runApiHandler(
      { params: {}, query: {}, body: {} },
      {},
      async () => {
        throw new Error("Something else");
      },
    );

    expect((res.body as { message: string }).message).toBe("Something else");
  });
});
