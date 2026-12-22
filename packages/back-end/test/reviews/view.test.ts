import { omit } from "lodash";
import type { RevisionFields } from "shared/util";
import type { Revision } from "shared/enterprise";
import {
  featureChangeSet,
  featureReviewSides,
  patchChangeSet,
} from "back-end/src/reviews/changeSet";
import {
  placeComments,
  RawComment,
  withoutEmptyPlaceholders,
} from "back-end/src/reviews/view";
import { featureLogComment } from "back-end/src/reviews/adapters/feature";
import {
  genericReviewChangeSet,
  revisionComments,
} from "back-end/src/reviews/adapters/generic";
import { savedGroupAdapter } from "back-end/src/revisions/adapters/saved-group.adapter";
import { getAdapter } from "back-end/src/revisions";
import type { Context } from "back-end/src/models/BaseModel";

const ENVS = ["dev", "production"];

function featureReviewChangeSet(
  status: string,
  live: RevisionFields,
  base: RevisionFields,
  draft: RevisionFields,
) {
  const { before, after } = featureReviewSides(status, live, base, draft, ENVS);
  return featureChangeSet(before, after);
}

describe("featureChangeSet", () => {
  const r = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    environments: ["production"],
    ...extra,
  });

  it("maps rule adds, removals, edits and moves plus field changes", () => {
    const changes = featureChangeSet(
      {
        defaultValue: "false",
        rules: [r("r1"), r("r2"), r("r3", { value: "a" })],
      },
      {
        defaultValue: "true",
        rules: [r("r2"), r("r1"), r("r3", { value: "b" }), r("r4")],
      },
    );
    expect(changes.fields).toEqual([
      { field: "defaultValue", before: "false", after: "true" },
    ]);
    expect(changes.rules.map((c) => [c.ruleId, c.change])).toEqual([
      ["r2", "moved"],
      ["r1", "moved"],
      ["r3", "modified"],
      ["r4", "added"],
    ]);
    const named = (...ids: string[]) =>
      ids.map((id) => ({ id, description: "" }));
    expect(changes.ruleOrder).toEqual({
      before: named("r1", "r2", "r3"),
      after: named("r2", "r1", "r3"),
    });
  });

  it("ignores undefined keys, Date vs string and absent-off environments", () => {
    const date = new Date("2026-01-01T00:00:00Z");
    const changes = featureChangeSet(
      {
        environmentsEnabled: { dev: false, production: true },
        metadata: { owner: "", neverStale: undefined, jsonSchema: { date } },
        rules: [],
      },
      {
        environmentsEnabled: { production: true },
        metadata: { owner: "", jsonSchema: { date: date.toISOString() } },
        rules: [],
      },
    );
    expect(changes.fields).toEqual([]);
  });

  it("still reports an environment turned on", () => {
    const changes = featureChangeSet(
      { environmentsEnabled: { production: false }, rules: [] },
      { environmentsEnabled: { production: true }, rules: [] },
    );
    expect(changes.fields.map((f) => f.field)).toEqual(["environmentsEnabled"]);
  });

  it("reads a metadata key stored as null as absent", () => {
    const changes = featureChangeSet(
      { metadata: { description: "a", tags: [] }, rules: [] },
      {
        metadata: { description: "a", tags: [], neverStale: null },
        rules: [],
      },
    );
    expect(changes.fields).toEqual([]);
    const edited = featureChangeSet(
      { metadata: { description: "a", neverStale: true }, rules: [] },
      { metadata: { description: "a", neverStale: null }, rules: [] },
    );
    expect(edited.fields.map((f) => f.field)).toEqual(["metadata"]);
  });

  it("reports a removed rule", () => {
    const changes = featureChangeSet(
      { rules: [r("r1"), r("r2")] },
      { rules: [r("r1")] },
    );
    expect(changes.rules).toEqual([
      expect.objectContaining({ ruleId: "r2", change: "removed" }),
    ]);
  });
});

describe("featureReviewChangeSet", () => {
  const base = {
    defaultValue: "false",
    environmentsEnabled: { production: false },
    rules: [],
  };
  const draft = {
    defaultValue: "true",
    environmentsEnabled: { production: true },
    rules: [{ id: "r1", environments: ["production"] }],
  } as unknown as RevisionFields;
  // After publishing, live holds exactly what the draft did.
  const liveAfterPublish = draft;

  it("compares a published draft with its base, not with live", () => {
    const changes = featureReviewChangeSet(
      "published",
      liveAfterPublish,
      base as unknown as RevisionFields,
      draft,
    );
    expect(changes.fields.map((f) => [f.field, f.before, f.after])).toEqual([
      ["defaultValue", "false", "true"],
      ["environmentsEnabled", { production: false }, { production: true }],
    ]);
    expect(changes.rules.map((c) => [c.ruleId, c.change])).toEqual([
      ["r1", "added"],
    ]);
  });

  it("compares a discarded draft with its base, whatever is live now", () => {
    const changes = featureReviewChangeSet(
      "discarded",
      liveAfterPublish,
      base as unknown as RevisionFields,
      draft,
    );
    expect(changes.fields.map((f) => f.field)).toEqual([
      "defaultValue",
      "environmentsEnabled",
    ]);
    expect(changes.rules.map((c) => [c.ruleId, c.change])).toEqual([
      ["r1", "added"],
    ]);
  });

  it("compares an open draft with live", () => {
    const changes = featureReviewChangeSet(
      "pending-review",
      liveAfterPublish,
      base as unknown as RevisionFields,
      draft,
    );
    expect(changes.fields).toEqual([]);
    expect(changes.rules).toEqual([]);
  });

  describe("an open draft that live has moved past", () => {
    const rule = (id: string, value: string) => ({
      id,
      type: "force",
      value,
      allEnvironments: true,
      enabled: true,
    });
    // v1 is the draft's base; v2 changed rule B and the default value since.
    const v1 = {
      version: 1,
      defaultValue: "a",
      environmentsEnabled: { dev: true, production: true },
      rules: [rule("A", "1"), rule("B", "1")],
    } as unknown as RevisionFields;
    const v2 = {
      ...v1,
      version: 2,
      defaultValue: "b",
      rules: [rule("A", "1"), rule("B", "2")],
    } as unknown as RevisionFields;

    it("shows only what publishing changes, keeping live's newer edits", () => {
      const editsA = {
        ...v1,
        version: 3,
        rules: [rule("A", "9"), rule("B", "1")],
      } as unknown as RevisionFields;
      const changes = featureReviewChangeSet("pending-review", v2, v1, editsA);
      expect(changes.fields).toEqual([]);
      expect(
        changes.rules.map((c) => [c.ruleId, c.change, c.before, c.after]),
      ).toEqual([["A", "modified", rule("A", "1"), rule("A", "9")]]);
    });

    it("falls back to the draft itself while a conflict is unresolved", () => {
      const editsB = {
        ...v1,
        version: 3,
        rules: [rule("A", "1"), rule("B", "3")],
      } as unknown as RevisionFields;
      const changes = featureReviewChangeSet("pending-review", v2, v1, editsB);
      expect(
        changes.rules.map((c) => [c.ruleId, c.change, c.before, c.after]),
      ).toEqual([["B", "modified", rule("B", "2"), rule("B", "3")]]);
    });

    it("keeps the draft's ramp actions, which the merge does not carry", () => {
      const rampActions = [
        { mode: "detach", ruleId: "A", rampScheduleId: "rs_1" },
      ];
      for (const rules of [
        [rule("A", "9"), rule("B", "1")],
        [rule("A", "1"), rule("B", "3")],
      ]) {
        const draft = {
          ...v1,
          version: 3,
          rules,
          rampActions,
        } as unknown as RevisionFields;
        expect(
          featureReviewSides("pending-review", v2, v1, draft, ENVS).after
            .rampActions,
        ).toEqual(rampActions);
      }
    });
  });

  it("keeps base fields the published draft did not store", () => {
    const changes = featureReviewChangeSet(
      "published",
      liveAfterPublish,
      base as unknown as RevisionFields,
      { defaultValue: "true", rules: [] } as unknown as RevisionFields,
    );
    expect(changes.fields.map((f) => f.field)).toEqual(["defaultValue"]);
  });
});

describe("patchChangeSet", () => {
  it("reads a Saved Group list edit as added and removed items", () => {
    const changes = patchChangeSet(
      { values: ["a", "b", "c"], groupName: "Beta" },
      [
        { op: "replace", path: "/values", value: ["b", "c", "d"] },
        { op: "replace", path: "/groupName", value: "Beta testers" },
        { op: "test", path: "/groupName", value: "Beta" },
      ],
    );
    expect(changes.lists).toEqual([
      { field: "values", added: ["d"], removed: ["a"] },
    ]);
    expect(changes.fields).toEqual([
      { field: "groupName", before: "Beta", after: "Beta testers" },
    ]);
  });

  it("shows a reordered list whole, since order can decide what's served", () => {
    const changes = patchChangeSet({ extends: ["theme", "ab"] }, [
      { op: "replace", path: "/extends", value: ["ab", "theme"] },
    ]);
    expect(changes.lists).toEqual([]);
    expect(changes.fields).toEqual([
      { field: "extends", before: ["theme", "ab"], after: ["ab", "theme"] },
    ]);
  });

  it("keeps a Saved Group's reordered list as added and removed items", () => {
    const changes = patchChangeSet({ values: ["a", "b", "c"] }, [
      { op: "replace", path: "/values", value: ["c", "b", "d"] },
    ]);
    expect(changes.fields).toEqual([]);
    expect(changes.lists).toEqual([
      { field: "values", added: ["d"], removed: ["a"] },
    ]);
  });

  it("skips no-op replaces", () => {
    expect(
      patchChangeSet({ x: 1 }, [{ op: "replace", path: "/x", value: 1 }]),
    ).toEqual({ fields: [], rules: [], lists: [], ruleOrder: null });
  });
});

describe("genericReviewChangeSet", () => {
  const context = {} as Context;
  const group = {
    id: "sg_1",
    organization: "org",
    groupName: "Beta",
    type: "list",
    attributeKey: "id",
    values: ["a", "b"],
    description: "First",
  };
  // Someone published a new description and value after this draft opened.
  const live = { ...group, values: ["a", "b", "d"], description: "Second" };
  const revision = (status: Revision["status"]) =>
    ({
      id: "rev_1",
      status,
      target: {
        type: "saved-group",
        id: "sg_1",
        snapshot: group,
        proposedChanges: [
          { op: "replace", path: "/values", value: ["a", "b", "c"] },
          { op: "replace", path: "/description", value: "Third" },
        ],
      },
    }) as unknown as Revision;

  it("compares an open revision with live, as publishing lands it", async () => {
    const changes = await genericReviewChangeSet(
      context,
      savedGroupAdapter,
      revision("pending-review"),
      live,
    );
    expect(changes.lists).toEqual([
      { field: "values", added: ["c"], removed: ["d"] },
    ]);
    expect(changes.fields).toEqual([
      { field: "description", before: "Second", after: "Third" },
    ]);
  });

  it("keeps a closed revision on the snapshot it recorded", async () => {
    for (const status of ["merged", "discarded"] as const) {
      const changes = await genericReviewChangeSet(
        context,
        savedGroupAdapter,
        revision(status),
        live,
      );
      expect(changes.lists).toEqual([
        { field: "values", added: ["c"], removed: [] },
      ]);
      expect(changes.fields).toEqual([
        { field: "description", before: "First", after: "Third" },
      ]);
    }
  });

  it("uses the snapshot when the entity is gone", async () => {
    const changes = await genericReviewChangeSet(
      context,
      savedGroupAdapter,
      revision("draft"),
      null,
    );
    expect(changes.fields).toEqual([
      { field: "description", before: "First", after: "Third" },
    ]);
  });
});

describe("genericReviewChangeSet for a viewer", () => {
  afterEach(() => jest.restoreAllMocks());

  it("shows each side only as this viewer may see it", async () => {
    const adapter = getAdapter("sdk-connection");
    jest
      .spyOn(adapter, "scrubForViewer")
      .mockImplementation(async (_context, _target, fragment) => ({
        ...fragment,
        ...(Array.isArray(fragment.sdkWebhooks) && {
          sdkWebhooks: fragment.sdkWebhooks.map((row: object) =>
            omit(row, "headers"),
          ),
        }),
      }));
    const hook = (endpoint: string) => ({
      id: "wh_1",
      endpoint,
      headers: '{"X-Token":"secret"}',
    });
    const changes = await genericReviewChangeSet(
      {} as Context,
      adapter,
      {
        id: "rev_1",
        status: "draft",
        target: {
          type: "sdk-connection",
          id: "sdk_1",
          snapshot: { id: "sdk_1", sdkWebhooks: [hook("https://a.test")] },
          proposedChanges: [
            {
              op: "replace",
              path: "/sdkWebhooks",
              value: [hook("https://b.test")],
            },
          ],
        },
      } as unknown as Revision,
      null,
    );
    expect(JSON.stringify(changes)).toContain("https://b.test");
    expect(JSON.stringify(changes)).not.toContain("secret");
  });
});

describe("comment anchors", () => {
  const comment = (id: string, ruleId?: string): RawComment => ({
    id,
    authorId: "u_guy",
    text: "hi",
    dateCreated: new Date(),
    anchor: ruleId
      ? { type: "rule" as const, env: "production", ruleId }
      : null,
    decision: "comment",
    resolved: false,
    deleted: false,
  });

  it("marks a comment whose rule is gone", () => {
    const placed = placeComments(
      [
        comment("c1", "r1"),
        comment("c2", "r1"),
        comment("c3", "gone"),
        comment("c4"),
      ],
      ["r1", "r2"],
    );
    expect(placed.map((c) => c.anchorMissing)).toEqual([
      false,
      false,
      true,
      false,
    ]);
  });

  it("reads a feature log comment with its anchor", () => {
    expect(
      featureLogComment({
        id: "log_1",
        action: "Comment",
        value: JSON.stringify({ comment: "Looks off" }),
        user: { type: "dashboard", id: "u_guy", name: "Guy", email: "g@x" },
        dateCreated: new Date("2026-10-19T00:00:00Z"),
        anchor: { type: "rule", ruleId: "r1", env: "production" },
      }),
    ).toEqual({
      id: "log_1",
      authorId: "u_guy",
      text: "Looks off",
      dateCreated: new Date("2026-10-19T00:00:00Z"),
      anchor: { type: "rule", ruleId: "r1", env: "production" },
      decision: "comment",
      resolved: false,
      deleted: false,
    });
    expect(
      featureLogComment({
        id: "log_2",
        action: "publish",
        value: "{}",
        user: null,
        dateCreated: new Date(),
      }),
    ).toBeNull();
  });
});

describe("deleted comment placeholders", () => {
  const scrubbed = {
    id: "c1",
    authorId: null,
    text: "",
    dateCreated: new Date("2026-10-19T00:00:00Z"),
    anchor: null,
    decision: "comment",
    resolved: false,
    deleted: true,
  };

  it("keeps a placeholder's anchor", () => {
    const anchor = { type: "rule", ruleId: "r1", env: "production" };
    expect(
      featureLogComment({
        id: "c1",
        action: "Comment",
        value: "{}",
        user: null,
        dateCreated: new Date("2026-10-19T00:00:00Z"),
        anchor,
        deleted: true,
      }),
    ).toEqual({ ...scrubbed, anchor });
    const revision = {
      reviews: [
        {
          id: "c1",
          userId: "",
          decision: "comment",
          dateCreated: new Date("2026-10-19T00:00:00Z"),
          anchor,
          deleted: true,
        },
      ],
    } as unknown as Revision;
    expect(revisionComments(revision)).toEqual([{ ...scrubbed, anchor }]);
  });

  it("keeps a generic verdict with nothing said", () => {
    const revision = {
      reviews: [
        {
          id: "v1",
          userId: "u_guy",
          decision: "approve",
          dateCreated: new Date("2026-10-19T00:00:00Z"),
        },
      ],
    } as unknown as Revision;
    expect(revisionComments(revision)).toEqual([
      {
        id: "v1",
        authorId: "u_guy",
        text: "",
        dateCreated: new Date("2026-10-19T00:00:00Z"),
        anchor: null,
        decision: "approve",
        resolved: false,
        deleted: false,
      },
    ]);
  });

  it("reads a verdict whose card was deleted as a placeholder", () => {
    expect(
      featureLogComment({
        id: "c1",
        action: "Approved",
        value: JSON.stringify({ comment: "Ship it", commentDeleted: true }),
        user: { type: "dashboard", id: "u_guy", name: "Guy", email: "g@x" },
        dateCreated: new Date("2026-10-19T00:00:00Z"),
      }),
    ).toEqual(scrubbed);
  });

  it("drops a placeholder once nothing replies to it", () => {
    const at = new Date("2026-10-19T00:00:00Z");
    const card = (id: string, over: Partial<RawComment> = {}): RawComment => ({
      id,
      authorId: "u_guy",
      text: "Hi",
      dateCreated: at,
      anchor: null,
      decision: "comment",
      resolved: false,
      deleted: false,
      ...over,
    });
    const deleted = { authorId: null, text: "", deleted: true };
    const kept = card("d1", deleted);
    const reply = card("r1", { anchor: { type: "comment", id: "d1" } });
    const empty = card("d2", deleted);
    const chain = card("d3", deleted);
    const deletedReply = card("d4", {
      ...deleted,
      anchor: { type: "comment", id: "d3" },
    });
    expect(
      withoutEmptyPlaceholders([kept, reply, empty, chain, deletedReply]).map(
        (c) => c.id,
      ),
    ).toEqual(["d1", "r1"]);
  });
});
