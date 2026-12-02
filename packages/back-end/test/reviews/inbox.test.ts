import type { RequestedReviewer } from "shared/validators";
import {
  type ReviewerVerdict,
  verdictsFromRevisionReviews,
} from "shared/enterprise";
import { ANY_REVIEW_FOOTPRINT } from "shared/util";
import { NO_ENVIRONMENT_BINDING } from "shared/permissions";
import type { Context } from "back-end/src/models/BaseModel";
import type { FeatureReviewInboxRow } from "back-end/src/models/FeatureRevisionModel";
import type { ReviewInboxRevisionRow } from "back-end/src/reviews/inboxRevisionRow";
import {
  getFeatureReviewInboxFootprints,
  getFeatureReviewInboxRows,
} from "back-end/src/models/FeatureRevisionModel";
import {
  getFeatureReadScopesByIds,
  getFeaturesByIds,
} from "back-end/src/models/FeatureModel";
import { hydrateRefs } from "back-end/src/notifications/hydrate";
import { refKey } from "back-end/src/notifications/entities";
import type { EntityRef, Hydrated } from "back-end/src/notifications/types";
import {
  classifyRow,
  decodeInboxCursor,
  getInbox,
  getInboxPosition,
  groupByParent,
  InboxItem,
  inboxPosition,
  listInboxRows,
  matchesInboxQuery,
  mayReviewUnasked,
  selectInboxPage,
  sortAndPage,
} from "back-end/src/reviews/inbox";
import { reviewInboxFilter } from "back-end/src/reviews/inboxFilter";
import {
  REVISION_INBOX_PROJECTION,
  toReviewInboxRevisionRow,
} from "back-end/src/reviews/inboxRevisionRow";
import { migrateRevision } from "back-end/src/revisions/migrateRevision";

// Lazy, so the real module loads on first use and the model import cycles
// resolve as they do without the mock.
function mockPartly(path: string, names: string[]) {
  const fakes = new Map(names.map((name) => [name, jest.fn()]));
  return new Proxy(
    {},
    {
      get: (...[, prop]: [object, string]) =>
        fakes.get(prop) ?? jest.requireActual(path)[prop],
    },
  );
}
jest.mock("back-end/src/models/FeatureRevisionModel", () =>
  mockPartly("back-end/src/models/FeatureRevisionModel", [
    "getFeatureReviewInboxRows",
    "getFeatureReviewInboxFootprints",
  ]),
);
jest.mock("back-end/src/models/FeatureModel", () =>
  mockPartly("back-end/src/models/FeatureModel", [
    "getFeatureReadScopesByIds",
    "getFeaturesByIds",
  ]),
);
jest.mock("back-end/src/notifications/hydrate", () =>
  mockPartly("back-end/src/notifications/hydrate", ["hydrateRefs"]),
);

const ask = (
  type: "user" | "team",
  id: string,
  extra: Partial<RequestedReviewer> = {},
): RequestedReviewer =>
  ({
    ...(type === "user" ? { type, userId: id } : { type, teamId: id }),
    requestedByUserId: "u_priya",
    dateRequested: new Date(),
    dateRemoved: null,
    ...extra,
  }) as RequestedReviewer;
const membersOf = (teamId: string) =>
  teamId === "team_a" ? ["u_guy", "u_sam"] : [];
const base = {
  authorId: "u_priya",
  me: "u_guy",
  myTeamIds: ["team_a"],
  membersOf,
  canReview: false,
};
const verdict = (
  userId: string,
  decision: ReviewerVerdict["decision"],
  stale = false,
): ReviewerVerdict => ({ userId, decision, stale });

describe("classifyRow", () => {
  const reviewStatuses = ["pending-review", "changes-requested", "approved"];

  it.each(reviewStatuses)("asks me directly while %s", (status) => {
    expect(
      classifyRow({
        ...base,
        status,
        reviewers: [ask("user", "u_guy")],
        verdicts: [],
      }),
    ).toBe("need");
  });

  it("is not mine before review is requested", () => {
    expect(
      classifyRow({
        ...base,
        status: "draft",
        reviewers: [ask("user", "u_guy")],
        verdicts: [],
      }),
    ).toBeNull();
  });

  it("drops a removed ask", () => {
    expect(
      classifyRow({
        ...base,
        status: "pending-review",
        reviewers: [ask("user", "u_guy", { dateRemoved: new Date() })],
        verdicts: [],
      }),
    ).toBeNull();
  });

  it("asks my team until another member approves", () => {
    const input = {
      ...base,
      status: "pending-review",
      reviewers: [ask("team", "team_a")],
    };
    expect(classifyRow({ ...input, verdicts: [] })).toBe("need");
    expect(
      classifyRow({ ...input, verdicts: [verdict("u_sam", "approved")] }),
    ).toBeNull();
  });

  it("is done once I gave an active verdict", () => {
    for (const decision of ["approved", "changes-requested"] as const) {
      expect(
        classifyRow({
          ...base,
          status: "pending-review",
          reviewers: [ask("user", "u_guy")],
          verdicts: [verdict("u_guy", decision)],
        }),
      ).toBeNull();
    }
  });

  it("asks for another look when I am asked again after my verdict", () => {
    expect(
      classifyRow({
        ...base,
        status: "changes-requested",
        reviewers: [ask("user", "u_guy")],
        verdicts: [
          {
            ...verdict("u_guy", "changes-requested"),
            dateCreated: new Date("2026-10-19T10:00:00Z"),
          },
        ],
      }),
    ).toBe("again");
  });

  it("asks again when my verdict went stale", () => {
    expect(
      classifyRow({
        ...base,
        status: "pending-review",
        reviewers: [ask("user", "u_guy")],
        verdicts: [verdict("u_guy", "approved", true)],
      }),
    ).toBe("again");
  });

  it.each([
    ["draft", "yours"],
    ["changes-requested", "yours"],
    ["pending-review", "waiting"],
    ["approved", "ready"],
  ])("puts my own %s draft in %s", (status, lane) => {
    expect(
      classifyRow({
        ...base,
        authorId: "u_guy",
        status,
        reviewers: [ask("user", "u_sam")],
        verdicts: [],
      }),
    ).toBe(lane);
  });

  it("ignores rows that are neither mine nor asked of me", () => {
    expect(
      classifyRow({
        ...base,
        status: "pending-review",
        reviewers: [ask("user", "u_sam"), ask("team", "team_other")],
        verdicts: [],
      }),
    ).toBeNull();
  });

  describe("a request that asks nobody", () => {
    const unasked = {
      ...base,
      status: "pending-review",
      reviewers: [] as RequestedReviewer[],
      verdicts: [] as ReviewerVerdict[],
    };

    it("needs the review of everyone who may review it", () => {
      expect(classifyRow({ ...unasked, canReview: true })).toBe("need");
      expect(classifyRow({ ...unasked, canReview: false })).toBeNull();
    });

    it("counts asks that were removed as no ask", () => {
      expect(
        classifyRow({
          ...unasked,
          canReview: true,
          reviewers: [ask("user", "u_sam", { dateRemoved: new Date() })],
        }),
      ).toBe("need");
    });

    it("leaves my lane once I gave a verdict, and comes back when it goes stale", () => {
      const reviewed = { ...unasked, canReview: true };
      expect(
        classifyRow({ ...reviewed, verdicts: [verdict("u_guy", "approved")] }),
      ).toBeNull();
      expect(
        classifyRow({
          ...reviewed,
          verdicts: [verdict("u_guy", "approved", true)],
        }),
      ).toBe("again");
    });

    it("is not open before review is requested, nor to its author", () => {
      expect(
        classifyRow({ ...unasked, canReview: true, status: "draft" }),
      ).toBeNull();
      expect(
        classifyRow({ ...unasked, canReview: true, authorId: "u_guy" }),
      ).toBe("waiting");
    });

    it("stays closed to a reviewer when someone else was asked", () => {
      expect(
        classifyRow({
          ...unasked,
          canReview: true,
          reviewers: [ask("user", "u_sam")],
        }),
      ).toBeNull();
    });
  });
});

describe("mayReviewUnasked", () => {
  const permissions = () => ({
    canReviewFeatureDrafts: jest.fn(() => true),
    canRevisionAction: jest.fn(() => true),
    canUpdateSDKConnection: jest.fn(() => true),
  });

  it("asks a Feature Flag's primary and governing Projects", () => {
    const p = permissions();
    expect(
      mayReviewUnasked(p, { engine: "feature", projects: ["prj_a", "prj_b"] }),
    ).toBe(true);
    expect(p.canReviewFeatureDrafts).toHaveBeenCalledWith(
      { project: "prj_a" },
      ANY_REVIEW_FOOTPRINT,
      ["prj_b"],
    );
  });

  it("asks for review rights on Saved Groups, Constants and Configs", () => {
    const p = permissions();
    p.canRevisionAction.mockReturnValue(false);
    expect(
      mayReviewUnasked(p, {
        engine: "generic",
        type: "config",
        projects: ["prj_a"],
      }),
    ).toBe(false);
    expect(p.canRevisionAction).toHaveBeenCalledWith(
      "config",
      "review",
      { projects: ["prj_a"] },
      NO_ENVIRONMENT_BINDING,
    );
  });

  it("asks an SDK Connection's manage right, in any environment", () => {
    const p = permissions();
    mayReviewUnasked(p, {
      engine: "generic",
      type: "sdk-connection",
      projects: [],
    });
    expect(p.canUpdateSDKConnection).toHaveBeenCalledWith(
      { projects: [], environment: "" },
      { projects: [], environment: "" },
    );
    expect(p.canRevisionAction).not.toHaveBeenCalled();
  });
});

describe("reviewInboxFilter", () => {
  const filter = reviewInboxFilter({
    keys: ["user:u_guy", "team:team_a"],
    userId: "u_guy",
    authorField: "authorId",
  });
  const inReview = { $in: ["pending-review", "changes-requested", "approved"] };

  it("finds requests asked of me or my teams, while in review", () => {
    expect(filter.$or).toContainEqual({
      status: inReview,
      reviewerKeys: { $in: ["user:u_guy", "team:team_a"] },
    });
  });

  it("finds requests that ask nobody, including ones from before asks existed", () => {
    expect(filter.$or).toContainEqual({
      status: inReview,
      "reviewerKeys.0": { $exists: false },
    });
  });

  it("finds my own open drafts, by each engine's author field", () => {
    expect(filter.$or).toContainEqual({
      status: {
        $in: ["draft", "approved", "changes-requested", "pending-review"],
      },
      authorId: "u_guy",
    });
    expect(
      reviewInboxFilter({
        keys: [],
        userId: "u_guy",
        authorField: "createdBy.id",
      }).$or,
    ).toContainEqual(expect.objectContaining({ "createdBy.id": "u_guy" }));
  });
});

describe("sortAndPage", () => {
  const item = (ref: string, iso: string): InboxItem => ({
    engine: "feature",
    ref,
    target: {
      type: "feature",
      id: ref.split(":")[0],
      version: Number(ref.split(":")[1]),
    },
    lane: "need",
    status: "pending-review",
    name: ref,
    title: null,
    parent: { type: "feature", key: ref.split(":")[0], name: "" },
    author: null,
    reviewers: [],
    reviewRequestedAt: null,
    lastActivityAt: new Date(iso),
    environments: [],
    commentCount: 0,
  });
  const items = [
    item("a:1", "2026-10-01T00:00:00Z"),
    item("b:1", "2026-10-03T00:00:00Z"),
    item("a:2", "2026-10-02T00:00:00Z"),
  ];

  it("sorts by last activity and pages with a cursor", () => {
    const first = sortAndPage(items, null, 2);
    expect(first.items.map((i) => i.ref)).toEqual(["b:1", "a:2"]);
    const second = sortAndPage(
      items,
      decodeInboxCursor(first.nextCursor ?? ""),
      2,
    );
    expect(second.items.map((i) => i.ref)).toEqual(["a:1"]);
    expect(second.nextCursor).toBeNull();
  });

  it("groups by parent", () => {
    expect(groupByParent(items).map((g) => g.refs)).toEqual([
      ["feature:a:1", "feature:a:2"],
      ["feature:b:1"],
    ]);
  });
});

describe("selectInboxPage", () => {
  // 1,200 requests, one a second; every third one is my own draft.
  const all = Array.from({ length: 1200 }, (_, i) => ({
    engine: "generic" as const,
    ref: `rev_${String(i).padStart(4, "0")}`,
    lastActivityAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
    lane: i % 3 === 0 ? ("yours" as const) : ("need" as const),
    name: `flag-${i}`,
    title: i === 4 ? "Rare change" : null,
    author: { id: "u_priya", name: "Priya" },
  }));

  it("pages through every request in the lane, newest first", () => {
    const seen: string[] = [];
    let cursor = null;
    for (let i = 0; i < 40; i++) {
      const page = selectInboxPage(all, { lane: "need", cursor, limit: 50 });
      seen.push(...page.items.map((r) => r.ref));
      if (!page.nextCursor) break;
      cursor = decodeInboxCursor(page.nextCursor);
    }
    expect(seen).toHaveLength(800);
    expect(new Set(seen).size).toBe(800);
    expect(seen[0]).toBe("rev_1199");
    expect(seen.at(-1)).toBe("rev_0001");
  });

  it("counts every lane, whatever the page and the search", () => {
    const page = selectInboxPage(all, {
      lane: "need",
      q: "flag-2",
      cursor: null,
      limit: 50,
    });
    expect(page.counts).toEqual({
      need: 800,
      again: 0,
      yours: 400,
      waiting: 0,
      ready: 0,
    });
  });

  it("searches every request in the lane, not only the first page", () => {
    // One of the oldest of 800: far past any first page of the lane.
    const page = selectInboxPage(all, {
      lane: "need",
      q: "rare",
      cursor: null,
      limit: 50,
    });
    expect(page.items.map((r) => r.ref)).toEqual(["rev_0004"]);
    expect(page.nextCursor).toBeNull();
  });
});

describe("matchesInboxQuery", () => {
  const item = {
    name: "checkout-banner",
    title: "Raise rollout to 50%",
    author: { id: "u_1", name: "Alice Author" },
  };

  it("finds an item by its name, title or author, ignoring case", () => {
    expect(matchesInboxQuery(item, "CHECKOUT")).toBe(true);
    expect(matchesInboxQuery(item, "rollout")).toBe(true);
    expect(matchesInboxQuery(item, "alice")).toBe(true);
    expect(matchesInboxQuery(item, "bob")).toBe(false);
  });

  it("matches everything on an empty query, and copes with no title or author", () => {
    expect(matchesInboxQuery(item, "  ")).toBe(true);
    expect(
      matchesInboxQuery({ name: "x", title: null, author: null }, "y"),
    ).toBe(false);
  });
});

const genericRow = (
  i: number,
  extra: Partial<ReviewInboxRevisionRow> = {},
): ReviewInboxRevisionRow => ({
  id: `rev_${String(i).padStart(3, "0")}`,
  version: 2,
  status: "pending-review",
  authorId: `u_${String(i).padStart(3, "0")}`,
  dateUpdated: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
  target: { type: "constant", id: `const_${i}`, projects: ["prj_a"] },
  requestedReviewers: [],
  reviews: [],
  reviewRequestedAt: null,
  lastActivityAt: null,
  ...extra,
});

const featureRow = (
  featureId: string,
  extra: Partial<FeatureReviewInboxRow> = {},
): FeatureReviewInboxRow => ({
  featureId,
  version: 3,
  status: "pending-review",
  createdBy: { type: "dashboard", id: "u_priya", email: "", name: "Priya" },
  requestedReviewers: [],
  reviews: [],
  reviewRequestedAt: null,
  lastActivityAt: null,
  dateUpdated: new Date("2026-01-02T00:00:00Z"),
  ...extra,
});

const constantEntity = (
  id: string,
  entity: Partial<Hydrated> = {},
): [string, Hydrated] => [
  refKey({ type: "constant", id }),
  { name: `name-${id}`, exists: true, canView: true, ...entity },
];

const reviewer = (allowed: boolean) => ({
  canReviewFeatureDrafts: jest.fn(() => allowed),
  canRevisionAction: jest.fn(() => allowed),
  canUpdateSDKConnection: jest.fn(() => allowed),
});

describe("listInboxRows", () => {
  const viewer = (allowed: boolean) => ({
    me: "u_guy",
    myTeamIds: [],
    membersOf: () => [],
    permissions: reviewer(allowed),
  });

  it("lists only rows whose live entity the viewer can read", () => {
    const rows = listInboxRows(
      {
        features: [featureRow("readable"), featureRow("hidden")],
        generic: [genericRow(1), genericRow(2), genericRow(3)],
      },
      {
        features: new Map([["readable", { id: "readable", project: "" }]]),
        entities: new Map([
          constantEntity("const_1"),
          constantEntity("const_2", { canView: false }),
          constantEntity("const_3", { exists: false, canView: false }),
        ]),
      },
      viewer(true),
    );
    expect(rows.map((r) => r.ref).sort()).toEqual(["readable:3", "rev_001"]);
  });

  it("names a row from the lookup: a Feature Flag by its id, a Constant by its key", () => {
    const rows = listInboxRows(
      { features: [featureRow("checkout")], generic: [genericRow(1)] },
      {
        features: new Map([["checkout", { id: "checkout", project: "" }]]),
        entities: new Map([constantEntity("const_1", { key: "max-items" })]),
      },
      viewer(true),
    );
    expect(
      rows.map((r) => ({ ref: r.ref, name: r.name, parent: r.parent })),
    ).toEqual([
      {
        ref: "checkout:3",
        name: "checkout",
        parent: { type: "feature", key: "checkout", name: "checkout" },
      },
      {
        ref: "rev_001",
        name: "name-const_1",
        parent: { type: "constant", key: "max-items", name: "name-const_1" },
      },
    ]);
  });

  it("asks a request that asks nobody for review rights on the live Feature Flag's Project and the draft's Projects", () => {
    const lookups = {
      features: new Map([["checkout", { id: "checkout", project: "prj_a" }]]),
      entities: new Map([constantEntity("const_1")]),
    };
    const lean = {
      features: [featureRow("checkout")],
      generic: [genericRow(1)],
    };

    const allowed = viewer(true);
    expect(listInboxRows(lean, lookups, allowed).map((r) => r.lane)).toEqual([
      "need",
      "need",
    ]);
    expect(allowed.permissions.canReviewFeatureDrafts).toHaveBeenCalledWith(
      { project: "prj_a" },
      ANY_REVIEW_FOOTPRINT,
      [],
    );
    expect(allowed.permissions.canRevisionAction).toHaveBeenCalledWith(
      "constant",
      "review",
      { projects: ["prj_a"] },
      NO_ENVIRONMENT_BINDING,
    );
    expect(listInboxRows(lean, lookups, viewer(false))).toEqual([]);
  });
});

describe("inboxPosition", () => {
  const row = (ref: string, iso: string, lane: InboxItem["lane"]) => ({
    engine: "generic" as const,
    ref,
    lastActivityAt: new Date(iso),
    lane,
    parent: { type: "constant", key: ref, name: ref },
    version: 1,
  });
  const rows = [
    row("rev_b", "2026-10-02T00:00:00Z", "yours"),
    row("rev_a", "2026-10-03T00:00:00Z", "need"),
    row("rev_c", "2026-10-01T00:00:00Z", "need"),
  ];

  it("places a request in the whole inbox, every lane, newest first", () => {
    expect(inboxPosition(rows, "generic", "rev_b")).toEqual({
      index: 1,
      total: 3,
      lane: "yours",
      lastActivityAt: new Date("2026-10-02T00:00:00Z"),
      previous: {
        engine: "generic",
        ref: "rev_a",
        parent: { type: "constant", key: "rev_a", name: "rev_a" },
        version: 1,
      },
      next: {
        engine: "generic",
        ref: "rev_c",
        parent: { type: "constant", key: "rev_c", name: "rev_c" },
        version: 1,
      },
    });
  });

  it("has no neighbour past either end, and no place for a request it does not list", () => {
    expect(inboxPosition(rows, "generic", "rev_a")?.previous).toBeNull();
    expect(inboxPosition(rows, "generic", "rev_c")?.next).toBeNull();
    expect(inboxPosition(rows, "feature", "rev_a")).toBeNull();
  });
});

describe("the inbox reads", () => {
  // 120 requests that ask nobody, each by its own author, one a second.
  const generic = Array.from({ length: 120 }, (_, i) => genericRow(i));
  const getInboxPageRevisions = jest.fn();
  const hydrated = jest.mocked(hydrateRefs);
  const userRefs = () =>
    hydrated.mock.calls
      .flatMap(([, refs]) => refs as EntityRef[])
      .filter((r) => r.type === "user")
      .map((r) => r.id);
  const context = {
    userId: "u_guy",
    org: { id: "org_1", members: [], settings: {} },
    teams: [],
    permissions: reviewer(true),
    models: {
      revisions: {
        getReviewInboxRows: jest.fn(async () => generic),
        getInboxPageRevisions,
      },
      featureRevisionLogs: {
        getReviewEntriesForRevisions: jest.fn(async () => []),
      },
    },
  } as unknown as Context;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getFeatureReviewInboxRows).mockResolvedValue([]);
    jest.mocked(getFeatureReviewInboxFootprints).mockResolvedValue([]);
    jest.mocked(getFeatureReadScopesByIds).mockResolvedValue([]);
    jest.mocked(getFeaturesByIds).mockResolvedValue([]);
    getInboxPageRevisions.mockResolvedValue([]);
    hydrated.mockImplementation(async (...[, refs]) => {
      return new Map(
        refs.map((r): [string, Hydrated] => [
          refKey(r),
          {
            name: r.type === "user" ? `Person ${r.id.slice(2)}` : r.id,
            exists: true,
            canView: true,
          },
        ]),
      );
    });
  });

  it("loads authors, reviewers and the revisions themselves for the page alone", async () => {
    const inbox = await getInbox(context, {
      lane: "need",
      group: "none",
      cursor: undefined,
    });
    expect(inbox.counts).toMatchObject({ need: 120 });
    expect(inbox.items).toHaveLength(50);
    expect(inbox.items[0].ref).toBe("rev_119");
    const page = inbox.items.map((i) => i.ref);
    expect(getInboxPageRevisions).toHaveBeenCalledTimes(1);
    expect(getInboxPageRevisions).toHaveBeenCalledWith(page);
    expect(new Set(userRefs())).toEqual(
      new Set(page.map((ref) => `u_${ref.slice(4)}`)),
    );
    expect(inbox.items[0].author).toEqual({
      id: "u_119",
      name: "Person 119",
    });
  });

  it("searches the authors of the whole lane, past the first page", async () => {
    const inbox = await getInbox(context, {
      lane: "need",
      group: "none",
      cursor: undefined,
      q: "person 005",
    });
    expect(inbox.items.map((i) => i.ref)).toEqual(["rev_005"]);
    expect(new Set(userRefs()).size).toBe(120);
    expect(getInboxPageRevisions).toHaveBeenCalledWith(["rev_005"]);
  });

  it("places a request for the review page without loading any row", async () => {
    const position = await getInboxPosition(context, {
      engine: "generic",
      ref: "rev_005",
    });
    expect(position).toMatchObject({
      index: 114,
      total: 120,
      lane: "need",
      previous: { ref: "rev_006" },
      next: { ref: "rev_004" },
    });
    expect(getInboxPageRevisions).not.toHaveBeenCalled();
    expect(userRefs()).toEqual([]);
  });
});

// A MongoDB inclusion projection: dotted paths, applied to each object of an
// array.
type ProjectionTree = { [key: string]: ProjectionTree | true };
function project(doc: unknown, projection: Record<string, 1>): unknown {
  const tree: ProjectionTree = {};
  for (const path of Object.keys(projection)) {
    const parts = path.split(".");
    let node = tree;
    for (const part of parts.slice(0, -1)) {
      const next = node[part];
      node[part] = next && next !== true ? next : {};
      node = node[part] as ProjectionTree;
    }
    node[parts[parts.length - 1]] = true;
  }
  const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    !(v instanceof Date);
  const apply = (value: unknown, node: ProjectionTree | true): unknown => {
    if (node === true) return value;
    if (Array.isArray(value)) {
      return value.filter(isObject).map((v) => apply(v, node));
    }
    if (!isObject(value)) return undefined;
    return Object.fromEntries(
      Object.entries(node).flatMap(([key, sub]) =>
        key in value ? [[key, apply(value[key], sub)]] : [],
      ),
    );
  };
  return apply(doc, tree);
}

describe("the inbox's read of a generic revision", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 9, minute));
  const snapshot = {
    id: "const_1",
    key: "max-items",
    value: "a long value",
    project: "prj_a",
  };
  // From before verdicts carried `stale`: u_guy approved in a cycle that a
  // later review request replaced, and only the activity log says so.
  const legacy = {
    id: "rev_legacy",
    organization: "org_1",
    version: 2,
    title: "Revision 2",
    authorId: "u_priya",
    status: "pending-review",
    target: {
      type: "constant",
      id: "const_1",
      snapshot,
      proposedChanges: [{ op: "replace", path: "/value", value: "b" }],
    },
    reviews: [
      {
        id: "rev_verdict",
        userId: "u_guy",
        decision: "approve",
        comment: "LGTM",
        dateCreated: at(4),
      },
      {
        id: "rev_comment",
        userId: "u_sam",
        decision: "comment",
        comment: "A comment the inbox has no use for",
        dateCreated: at(5),
      },
    ],
    activityLog: [
      {
        id: "act_1",
        userId: "u_priya",
        action: "created",
        dateCreated: at(1),
        targetSnapshot: snapshot,
      },
      {
        id: "act_2",
        userId: "u_priya",
        action: "review-requested",
        dateCreated: at(2),
      },
      { id: "act_3", userId: "u_guy", action: "approved", dateCreated: at(4) },
      {
        id: "act_4",
        userId: "u_priya",
        action: "reopened",
        dateCreated: at(6),
      },
      {
        id: "act_5",
        userId: "u_priya",
        action: "review-requested",
        dateCreated: at(7),
      },
    ],
    dateCreated: at(1),
    dateUpdated: at(7),
  };
  const lanes = (projection: Record<string, 1>) =>
    listInboxRows(
      {
        features: [],
        generic: [toReviewInboxRevisionRow(project(legacy, projection))],
      },
      { features: new Map(), entities: new Map([constantEntity("const_1")]) },
      {
        me: "u_guy",
        myTeamIds: [],
        membersOf: () => [],
        permissions: reviewer(true),
      },
    ).map((r) => r.lane);

  it("reads no comment text, proposed change or log snapshot", () => {
    expect(project(legacy, REVISION_INBOX_PROJECTION)).toMatchObject({
      reviews: [
        { userId: "u_guy", decision: "approve", dateCreated: at(4) },
        { userId: "u_sam", decision: "comment", dateCreated: at(5) },
      ],
      activityLog: legacy.activityLog.map(({ action, dateCreated }) => ({
        action,
        dateCreated,
      })),
      target: {
        type: "constant",
        id: "const_1",
        snapshot: { project: "prj_a" },
      },
    });
    expect(
      JSON.stringify(project(legacy, REVISION_INBOX_PROJECTION)),
    ).not.toMatch(/LGTM|a long value|proposedChanges|targetSnapshot/);
  });

  it("migrates the projected fields as it migrates the whole revision", () => {
    const row = toReviewInboxRevisionRow(
      project(legacy, REVISION_INBOX_PROJECTION),
    );
    const whole = migrateRevision(legacy);
    expect(row.title).toBeUndefined();
    expect(whole.title).toBeUndefined();
    expect(verdictsFromRevisionReviews(row.reviews)).toEqual(
      verdictsFromRevisionReviews(whole.reviews),
    );
    expect(row.reviews[0].stale).toBe(true);
    expect(row.target.projects).toEqual(["prj_a"]);
  });

  it("gives a legacy revision its lane only when migrate sees the projected log", () => {
    expect(lanes(REVISION_INBOX_PROJECTION)).toEqual(["again"]);
    const withoutLog = Object.fromEntries(
      Object.entries(REVISION_INBOX_PROJECTION).filter(
        ([path]) => !path.startsWith("activityLog."),
      ),
    ) as Record<string, 1>;
    // The old approval then reads as current, and the request leaves my lanes.
    expect(lanes(withoutLog)).toEqual([]);
  });
});
