import { describeShape, runJq } from "back-end/src/agent/jq";

const input = {
  experiments: [
    { id: "exp_1", status: "running", project: "a" },
    { id: "exp_2", status: "stopped", project: "a" },
    { id: "exp_3", status: "running", project: "b" },
  ],
  total: 3,
};

describe("runJq", () => {
  it("returns each value the filter emits", async () => {
    expect(await runJq(input, ".experiments[].id", 1000)).toEqual({
      ok: true,
      values: ["exp_1", "exp_2", "exp_3"],
    });
  });

  it("builds several views in one filter", async () => {
    const filter =
      "{total: (.experiments | length), byStatus: (.experiments | group_by(.status) | map({status: .[0].status, n: length}))}";
    expect(await runJq(input, filter, 1000)).toEqual({
      ok: true,
      values: [
        {
          total: 3,
          byStatus: [
            { status: "running", n: 2 },
            { status: "stopped", n: 1 },
          ],
        },
      ],
    });
  });

  it("reports a filter error", async () => {
    expect(await runJq(input, ".experiments | nope", 1000)).toEqual({
      ok: false,
      error: expect.stringContaining("nope/0 is not defined"),
    });
  });

  it("reads a leading dash as filter text, never as a jq flag", async () => {
    expect(await runJq(5, "-.", 1000)).toEqual({ ok: true, values: [-5] });
    // As a flag, -f would run the input itself as the program.
    expect(await runJq("PROGRAM", "-f", 1000)).toEqual({
      ok: false,
      error: expect.stringContaining("f/0 is not defined"),
    });
  });

  it("cannot see the host environment or filesystem", async () => {
    expect(await runJq(null, "$ENV.HOME", 1000)).toEqual({
      ok: true,
      values: ["/home/web_user"],
    });
    // Jest runs from packages/back-end, where ./package.json exists on disk.
    expect(
      await runJq(null, 'import "package" as $p {search: "."}; $p', 1000),
    ).toEqual({
      ok: false,
      error: expect.stringContaining("module not found"),
    });
  });

  it("stops a filter that never returns", async () => {
    expect(await runJq(null, "until(false; .)", 1000)).toEqual({
      ok: false,
      error: expect.stringContaining("timed out"),
    });
  });

  it("rejects output over the limit", async () => {
    expect(await runJq(null, "[range(1000)]", 100)).toEqual({
      ok: false,
      error: expect.stringContaining("the limit is 100"),
    });
  });

  it("survives a filter that exhausts memory", async () => {
    expect(await runJq(null, "[range(1e9)] | length", 1000)).toEqual({
      ok: false,
      error: expect.stringContaining("jq crashed"),
    });
    expect(await runJq(1, ". + 1", 1000)).toEqual({ ok: true, values: [2] });
  });

  it("queues runs beyond the concurrency limit", async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => runJq(i, ". + 1", 1000)),
    );
    expect(results).toEqual(
      Array.from({ length: 6 }, (_, i) => ({ ok: true, values: [i + 1] })),
    );
  });

  it("serializes a response only once it has a slot, and turns away a full queue", async () => {
    let serialized = 0;
    const response = {
      toJSON: () => {
        serialized++;
        return 1;
      },
    };
    // 2 run, 10 wait, 1 is turned away.
    const runs = Array.from({ length: 13 }, () => runJq(response, ".", 1000));
    expect(serialized).toBe(2);

    const results = await Promise.all(runs);
    expect(serialized).toBe(12);
    expect(results.filter((r) => !r.ok)).toEqual([
      { ok: false, error: "jq is busy. Retry in a moment." },
    ]);
  });
});

describe("describeShape", () => {
  it("outlines keys, types, and array lengths", () => {
    expect(
      describeShape({
        experiments: [{ id: "a", phases: [], archived: false }],
        total: 1,
        next: null,
      }),
    ).toBe(
      "{experiments: Array(1)<{id: string, phases: [], archived: boolean}>, total: number, next: null}",
    );
  });

  it("stops at a fixed depth and key count", () => {
    expect(
      describeShape({ a: { b: { c: { d: { e: { f: { g: 1 } } } } } } }),
    ).toBe("{a: {b: {c: {d: {e: {f: {…}}}}}}}");
    const wide = Object.fromEntries(
      Array.from({ length: 45 }, (_, i) => [`k${i}`, i]),
    );
    expect(describeShape(wide)).toContain("…5 more keys");
  });
});
