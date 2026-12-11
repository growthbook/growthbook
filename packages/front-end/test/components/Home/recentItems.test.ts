import {
  ActivityEvent,
  HistoryEvent,
  Lookup,
  lastChange,
  lastChangeText,
  recentItems,
  soleProject,
  withLastChange,
} from "@/components/Home/recentItems";

function known(items: Record<string, { name: string; projectId?: string }>) {
  const lookup: Lookup = (id) =>
    items[id]
      ? { name: items[id].name, projectId: items[id].projectId ?? null }
      : undefined;
  return lookup;
}

const none: Lookup = () => undefined;

function event(
  entity: HistoryEvent["entity"],
  dateCreated: string,
): HistoryEvent {
  return { entity, dateCreated };
}

describe("recentItems", () => {
  it("keeps the newest event for an item edited more than once", () => {
    const items = recentItems(
      [
        event(
          { object: "feature", id: "checkout-v2" },
          "2026-12-03T10:00:00.000Z",
        ),
        event(
          { object: "experiment", id: "exp_1" },
          "2026-12-03T09:00:00.000Z",
        ),
        event(
          { object: "feature", id: "checkout-v2" },
          "2026-12-02T08:00:00.000Z",
        ),
      ],
      {
        experiment: known({
          exp_1: { name: "Pricing page", projectId: "prj_a" },
        }),
        feature: known({ "checkout-v2": { name: "checkout-v2" } }),
        metric: none,
        savedGroup: none,
      },
    );
    expect(items).toEqual([
      {
        key: "feature:checkout-v2",
        type: "feature-flag",
        name: "checkout-v2",
        href: "/features/checkout-v2",
        projectId: null,
        at: Date.parse("2026-12-03T10:00:00.000Z"),
      },
      {
        key: "experiment:exp_1",
        type: "experiment",
        name: "Pricing page",
        href: "/experiment/exp_1",
        projectId: "prj_a",
        at: Date.parse("2026-12-03T09:00:00.000Z"),
      },
    ]);
  });

  it("stops at six items", () => {
    const flags = Object.fromEntries(
      Array.from({ length: 8 }, (_, i) => [`flag-${i}`, { name: `flag-${i}` }]),
    );
    const items = recentItems(
      Array.from({ length: 8 }, (_, i) =>
        event(
          { object: "feature", id: `flag-${i}` },
          `2026-12-0${8 - i}T00:00:00.000Z`,
        ),
      ),
      {
        experiment: none,
        feature: known(flags),
        metric: none,
        savedGroup: none,
      },
    );
    expect(items.map((i) => i.name)).toEqual([
      "flag-0",
      "flag-1",
      "flag-2",
      "flag-3",
      "flag-4",
      "flag-5",
    ]);
  });

  it("skips objects it can't link to and items that were deleted, without spending a slot", () => {
    const items = recentItems(
      [
        event({ object: "datasource", id: "ds_1" }, "2026-12-03T06:00:00.000Z"),
        event(
          { object: "experiment", id: "exp_gone" },
          "2026-12-03T05:00:00.000Z",
        ),
        event(
          { object: "savedGroup", id: "grp_1" },
          "2026-12-03T04:00:00.000Z",
        ),
      ],
      {
        experiment: none,
        feature: none,
        metric: none,
        savedGroup: known({ grp_1: { name: "Beta testers" } }),
      },
      1,
    );
    expect(items).toEqual([
      {
        key: "savedGroup:grp_1",
        type: "saved-group",
        name: "Beta testers",
        href: "/saved-groups/grp_1",
        projectId: null,
        at: Date.parse("2026-12-03T04:00:00.000Z"),
      },
    ]);
  });

  it("links a fact metric to its own page", () => {
    const items = recentItems(
      [
        event(
          { object: "metric", id: "fact__revenue" },
          "2026-12-03T02:00:00.000Z",
        ),
        event(
          { object: "metric", id: "met_signups" },
          "2026-12-03T01:00:00.000Z",
        ),
      ],
      {
        experiment: none,
        feature: none,
        metric: known({
          fact__revenue: { name: "Revenue" },
          met_signups: { name: "Signups" },
        }),
        savedGroup: none,
      },
    );
    expect(items.map((i) => [i.type, i.href])).toEqual([
      ["metric", "/fact-metrics/fact__revenue"],
      ["metric", "/metric/met_signups"],
    ]);
  });
});

describe("soleProject", () => {
  it("returns the Project when there is exactly one", () => {
    expect(soleProject(["prj_a"])).toBe("prj_a");
  });

  it("returns no Project for an item in several Projects", () => {
    expect(soleProject(["prj_a", "prj_b"])).toBe(null);
  });

  it("returns no Project when the list is empty or missing", () => {
    expect(soleProject([])).toBe(null);
    expect(soleProject(undefined)).toBe(null);
  });
});

describe("lastChange", () => {
  const item = {
    key: "experiment:exp_1",
    at: Date.parse("2026-12-03T09:00:00.000Z"),
  };
  const me = "u_me";

  function activity(
    event: ActivityEvent["event"],
    user: ActivityEvent["user"],
    dateCreated: string,
    entity: ActivityEvent["entity"] = { object: "experiment", id: "exp_1" },
  ): ActivityEvent {
    return { event, user, entity, dateCreated };
  }

  function label(events: ActivityEvent[]) {
    return lastChangeText(lastChange(item, events, me), "1 hour ago");
  }

  it("says the user edited the item when no one else changed it since", () => {
    expect(label([])).toBe("You edited 1 hour ago");
    expect(lastChange(item, [], me).at).toBe(item.at);
  });

  it("names someone else's newer change and uses its time", () => {
    const events = [
      activity(
        "experiment.start",
        { id: "u_ana", name: "Ana Diaz", email: "ana@example.com" },
        "2026-12-03T11:00:00.000Z",
      ),
    ];
    expect(label(events)).toBe("Started by Ana Diaz · 1 hour ago");
    expect(lastChange(item, events, me).at).toBe(
      Date.parse("2026-12-03T11:00:00.000Z"),
    );
  });

  it("falls back to the email, then to someone else with the verb kept, but never an id", () => {
    expect(
      label([
        activity(
          "experiment.stop",
          { id: "u_ana", name: "", email: "ana@example.com" },
          "2026-12-03T11:00:00.000Z",
        ),
      ]),
    ).toBe("Stopped by ana@example.com · 1 hour ago");
    expect(
      label([
        activity(
          "experiment.phase",
          { system: true },
          "2026-12-03T11:00:00.000Z",
        ),
      ]),
    ).toBe("Phase started by someone else · 1 hour ago");
  });

  it("credits an org key's change to the member whose role it assumed", () => {
    const slackbot = (requestedBy: {
      id: string;
      name: string;
      email: string;
    }) => ({
      apiKey: "key_1",
      name: "Slackbot",
      requestedBy,
      assumedRole: true,
    });
    expect(
      label([
        activity(
          "experiment.start",
          slackbot({ id: me, name: "Me", email: "me@example.com" }),
          "2026-12-03T11:00:00.000Z",
        ),
      ]),
    ).toBe("You edited 1 hour ago");
    expect(
      label([
        activity(
          "experiment.start",
          slackbot({ id: "u_ana", name: "Ana Diaz", email: "ana@example.com" }),
          "2026-12-03T11:00:00.000Z",
        ),
      ]),
    ).toBe("Started by Ana Diaz · 1 hour ago");
  });

  it("ignores older changes, the user's own, and other items", () => {
    expect(
      label([
        activity(
          "experiment.stop",
          { id: me, name: "Me", email: "me@example.com" },
          "2026-12-03T12:00:00.000Z",
        ),
        activity(
          "experiment.start",
          { id: "u_ana", name: "Ana Diaz", email: "ana@example.com" },
          "2026-12-03T12:00:00.000Z",
          { object: "experiment", id: "exp_2" },
        ),
        activity(
          "experiment.start",
          { id: "u_ana", name: "Ana Diaz", email: "ana@example.com" },
          "2026-12-03T08:00:00.000Z",
        ),
      ]),
    ).toBe("You edited 1 hour ago");
  });

  it("labels an event it has no verb for as an update", () => {
    expect(
      label([
        activity(
          "experiment.update",
          { id: "u_ana", name: "Ana Diaz", email: "ana@example.com" },
          "2026-12-03T11:00:00.000Z",
        ),
      ]),
    ).toBe("Updated by Ana Diaz · 1 hour ago");
  });
});

describe("withLastChange", () => {
  const ana = { id: "u_ana", name: "Ana Diaz", email: "ana@example.com" };
  const items = [
    { key: "feature:checkout-v2", at: Date.parse("2026-12-03T10:00:00.000Z") },
    { key: "experiment:exp_1", at: Date.parse("2026-12-03T09:00:00.000Z") },
  ];

  it("orders items by the time each one shows, newest first", () => {
    const rows = withLastChange(
      items,
      [
        {
          event: "experiment.start",
          user: ana,
          entity: { object: "experiment", id: "exp_1" },
          dateCreated: "2026-12-03T11:00:00.000Z",
        },
      ],
      "u_me",
    );
    expect(rows.map((r) => [r.key, r.change.at])).toEqual([
      ["experiment:exp_1", Date.parse("2026-12-03T11:00:00.000Z")],
      ["feature:checkout-v2", Date.parse("2026-12-03T10:00:00.000Z")],
    ]);
  });

  it("keeps the user's own times when it can't tell who the user is", () => {
    const rows = withLastChange(
      items,
      [
        {
          event: "experiment.start",
          user: ana,
          entity: { object: "experiment", id: "exp_1" },
          dateCreated: "2026-12-03T11:00:00.000Z",
        },
      ],
      undefined,
    );
    expect(rows.map((r) => [r.key, r.change.at])).toEqual([
      ["feature:checkout-v2", Date.parse("2026-12-03T10:00:00.000Z")],
      ["experiment:exp_1", Date.parse("2026-12-03T09:00:00.000Z")],
    ]);
  });
});
