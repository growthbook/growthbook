import { reviewTabPath, rowAnchor } from "back-end/src/notifications/anchors";
import { ev } from "./fixtures";

describe("rowAnchor", () => {
  it("keeps the event's own anchor", () => {
    const rule = { type: "rule" as const, env: "production", ruleId: "fr_1" };
    expect(
      rowAnchor(ev("commented", { commentId: "c1", anchor: rule })),
    ).toEqual(rule);
    const reply = { type: "comment" as const, id: "c1" };
    expect(
      rowAnchor(ev("commented", { commentId: "c2", anchor: reply })),
    ).toEqual(reply);
  });

  it("lands on the comment a comment or verdict carries", () => {
    for (const verb of [
      "commented",
      "commentEdited",
      "approved",
      "changesRequested",
    ] as const) {
      expect(
        rowAnchor(ev(verb, { commentId: "c9", reviewComment: "Note" })),
      ).toEqual({
        type: "comment",
        id: "c9",
      });
    }
  });

  it("has nowhere to land without a comment, or for other events", () => {
    expect(rowAnchor(ev("approved"))).toBeNull();
    // A verdict with no note still names its log entry.
    expect(rowAnchor(ev("approved", { commentId: "log_1" }))).toBeNull();
    expect(rowAnchor(ev("reviewRequested", { commentId: "c9" }))).toBeNull();
    expect(rowAnchor(null)).toBeNull();
  });

  it("becomes the link's anchor query, on the entity page's review tab", () => {
    expect(
      reviewTabPath(
        "/features/my-flag",
        4,
        rowAnchor(ev("commented", { commentId: "c9", reviewComment: "Hi" })),
      ),
    ).toBe("/features/my-flag?v=4&anchor=comment%3Ac9#review");
    expect(reviewTabPath("/saved-groups/grp_1", 2, null)).toBe(
      "/saved-groups/grp_1?v=2#review",
    );
    expect(reviewTabPath("/constants/k", undefined, null)).toBe(
      "/constants/k#review",
    );
  });
});
