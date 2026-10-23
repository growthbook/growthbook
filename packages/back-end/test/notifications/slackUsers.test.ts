import {
  FOUND_TTL_MS,
  NOT_FOUND_TTL_MS,
  SlackEmailCache,
  resolveSlackUserIds,
} from "back-end/src/notifications/slackUsers";

const directory: Record<string, string | null | undefined> = {
  "ana@acme.com": "U_ANA",
  "nobody@acme.com": null,
  "flaky@acme.com": undefined,
};

function stubLookup() {
  const lookup = jest.fn(async (email: string) => directory[email]);
  return lookup;
}

describe("resolveSlackUserIds", () => {
  it("prefers explicit links and only looks up verified emails", async () => {
    const lookup = stubLookup();
    const result = await resolveSlackUserIds({
      teamId: "T1",
      users: [
        { id: "u_ana", email: "Ana@Acme.com", verified: true },
        { id: "u_bob", email: "bob@acme.com", verified: true },
        { id: "u_eve", email: "ana@acme.com", verified: false },
        { id: "u_no", email: "nobody@acme.com", verified: true },
        { id: "u_flaky", email: "flaky@acme.com", verified: true },
      ],
      links: new Map([["u_bob", "U_BOB_LINK"]]),
      lookup,
      cache: new SlackEmailCache(),
    });
    expect(Object.fromEntries(result)).toEqual({
      u_ana: "U_ANA",
      u_bob: "U_BOB_LINK",
      u_eve: null,
      u_no: null,
    });
    expect(lookup.mock.calls.map((c) => c[0]).sort()).toEqual([
      "ana@acme.com",
      "flaky@acme.com",
      "nobody@acme.com",
    ]);
  });

  it("looks each email up once per batch", async () => {
    const lookup = stubLookup();
    const result = await resolveSlackUserIds({
      teamId: "T1",
      users: [
        { id: "u_1", email: "ana@acme.com", verified: true },
        { id: "u_2", email: "ANA@acme.com", verified: true },
      ],
      links: new Map(),
      lookup,
      cache: new SlackEmailCache(),
    });
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(result.get("u_2")).toBe("U_ANA");
  });

  it("caches matches and misses per workspace until they expire", async () => {
    const cache = new SlackEmailCache();
    const lookup = stubLookup();
    const users = [
      { id: "u_ana", email: "ana@acme.com", verified: true },
      { id: "u_no", email: "nobody@acme.com", verified: true },
      { id: "u_flaky", email: "flaky@acme.com", verified: true },
    ];
    const run = (now: number, teamId = "T1") =>
      resolveSlackUserIds({
        teamId,
        users,
        links: new Map(),
        lookup,
        cache,
        now,
      });

    await run(0);
    expect(lookup).toHaveBeenCalledTimes(3);

    // Failed lookups are never cached.
    await run(1000);
    expect(lookup.mock.calls.slice(3).map((c) => c[0])).toEqual([
      "flaky@acme.com",
    ]);

    // The miss expires first, the match later.
    lookup.mockClear();
    await run(NOT_FOUND_TTL_MS);
    expect(lookup.mock.calls.map((c) => c[0]).sort()).toEqual([
      "flaky@acme.com",
      "nobody@acme.com",
    ]);
    lookup.mockClear();
    await run(FOUND_TTL_MS);
    expect(lookup.mock.calls.map((c) => c[0])).toContain("ana@acme.com");

    // Another workspace is a separate cache.
    lookup.mockClear();
    await run(FOUND_TTL_MS, "T2");
    expect(lookup).toHaveBeenCalledTimes(3);
  });

  it("treats a throwing lookup as failed", async () => {
    const result = await resolveSlackUserIds({
      teamId: "T1",
      users: [{ id: "u_ana", email: "ana@acme.com", verified: true }],
      links: new Map(),
      lookup: async () => {
        throw new Error("ratelimited");
      },
      cache: new SlackEmailCache(),
    });
    expect(result.has("u_ana")).toBe(false);
  });
});
