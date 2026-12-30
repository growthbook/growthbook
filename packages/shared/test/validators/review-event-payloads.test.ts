import { z } from "zod";
import { eventRegistry } from "../../src/validators/events";

const resources = ["feature", "savedGroup", "constant", "config"] as const;

function revisionEvents(resource: (typeof resources)[number]) {
  return eventRegistry[resource] as Record<
    string,
    { schema: z.ZodObject<z.ZodRawShape> }
  >;
}

const userRef = { type: "user", userId: "u_bob" };
const teamRef = { type: "team", teamId: "team_platform" };

describe.each(resources)("%s review event payloads", (resource) => {
  const events = revisionEvents(resource);

  it("registers exactly the three notification-only review events", () => {
    expect(events["revision.reviewersChanged"]).toBeDefined();
    expect(events["revision.commentEdited"]).toBeDefined();
    expect(events["revision.commentDeleted"]).toBeDefined();
    for (const removed of [
      "revision.reviewersAdded",
      "revision.reviewerRemoved",
      "revision.reviewReRequested",
      "revision.reviewNudged",
    ]) {
      expect(events[removed]).toBeUndefined();
    }
  });

  it("reviewersChanged requires added, removed and reRequested", () => {
    const schema = events["revision.reviewersChanged"].schema.pick({
      added: true,
      removed: true,
      reRequested: true,
    });
    expect(
      schema.parse({ added: [userRef], removed: [teamRef], reRequested: [] }),
    ).toEqual({ added: [userRef], removed: [teamRef], reRequested: [] });
    expect(() => schema.parse({ added: [userRef], removed: [] })).toThrow();
    expect(() =>
      schema.parse({
        added: [{ type: "user" }],
        removed: [],
        reRequested: [],
      }),
    ).toThrow();
  });

  it("commentEdited carries the comment, its mentions and previous text", () => {
    const schema = events["revision.commentEdited"].schema;
    expect(Object.keys(schema.shape)).toEqual(
      expect.arrayContaining([
        "commentId",
        "anchor",
        "mentionedUserIds",
        "mentionedTeamIds",
        "previousComment",
        "reviewComment",
      ]),
    );
    const picked = schema.pick({ previousComment: true, reviewComment: true });
    expect(() => picked.parse({ reviewComment: "new" })).toThrow();
    expect(
      picked.parse({ previousComment: "old", reviewComment: "new" }),
    ).toEqual({ previousComment: "old", reviewComment: "new" });
  });

  it("commentDeleted carries the id, anchor and text as it was", () => {
    const schema = events["revision.commentDeleted"].schema;
    expect(Object.keys(schema.shape)).toEqual(
      expect.arrayContaining(["commentId", "anchor", "reviewComment"]),
    );
    expect(() => schema.pick({ reviewComment: true }).parse({})).toThrow();
  });

  it("reviewRequested has requestedReviewers but no per-event reviewers", () => {
    const shape = events["revision.reviewRequested"].schema.shape;
    expect(shape.reviewers).toBeUndefined();
    expect(shape.requestedReviewers).toBeDefined();
    expect(z.object({ r: shape.requestedReviewers }).parse({})).toEqual({});
  });
});
