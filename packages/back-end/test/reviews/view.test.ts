import type { RevisionFields } from "shared/util";
import {
  featureChangeSet,
  featureReviewChangeSet,
  patchChangeSet,
  withRuleCommentCounts,
} from "back-end/src/reviews/changeSet";
import {
  placeComments,
  RawComment,
  viewerCanReview,
} from "back-end/src/reviews/view";
import { featureLogComment } from "back-end/src/reviews/adapters/feature";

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

  it("skips no-op replaces", () => {
    expect(
      patchChangeSet({ x: 1 }, [{ op: "replace", path: "/x", value: 1 }]),
    ).toEqual({ fields: [], rules: [], lists: [] });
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
  });

  it("counts comments per rule and falls back when the rule is gone", () => {
    const placed = placeComments(
      [
        comment("c1", "r1"),
        comment("c2", "r1"),
        comment("c3", "gone"),
        comment("c4"),
      ],
      ["r1", "r2"],
    );
    expect(placed.comments.map((c) => c.anchorMissing)).toEqual([
      false,
      false,
      true,
      false,
    ]);
    const changes = withRuleCommentCounts(
      {
        fields: [],
        lists: [],
        rules: [
          {
            ruleId: "r1",
            change: "modified",
            environments: [],
            before: null,
            after: null,
            commentCount: 0,
          },
        ],
      },
      placed.counts,
    );
    expect(changes.rules[0].commentCount).toBe(2);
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

describe("viewerCanReview", () => {
  it("is false for the request's author", () => {
    expect(viewerCanReview(true, "u_alice", "u_alice")).toBe(false);
  });

  it("follows the engine for anyone else", () => {
    expect(viewerCanReview(true, "u_alice", "u_bob")).toBe(true);
    expect(viewerCanReview(false, "u_alice", "u_bob")).toBe(false);
    expect(viewerCanReview(true, null, "u_bob")).toBe(true);
  });
});
