import type { ReviewViewReviewer } from "@/components/Notifications/types";
import { reRequestRef } from "@/components/ReviewRequests/utils";

const reviewer = (
  over: Partial<
    Pick<ReviewViewReviewer, "kind" | "state" | "previousState" | "viaTeamId">
  > = {},
): ReviewViewReviewer => ({
  type: "user",
  userId: "u_bob",
  kind: "user",
  name: "Bob",
  state: "approved",
  previousState: null,
  viaTeamId: null,
  canApprove: true,
  requiredByPolicy: false,
  ...over,
});

describe("reRequestRef", () => {
  it("asks a reviewer with a verdict this round again", () => {
    expect(reRequestRef(reviewer())).toEqual({ type: "user", userId: "u_bob" });
    expect(reRequestRef(reviewer({ state: "changes" }))).toEqual({
      type: "user",
      userId: "u_bob",
    });
  });

  it("asks the team when the verdict fulfilled a team ask", () => {
    expect(reRequestRef(reviewer({ viaTeamId: "team_platform" }))).toEqual({
      type: "team",
      teamId: "team_platform",
    });
  });

  it("offers nothing for a stale verdict or an open ask", () => {
    expect(reRequestRef(reviewer({ state: "stale" }))).toBeNull();
    expect(
      reRequestRef(
        reviewer({ kind: "ask", state: "awaiting", previousState: "approved" }),
      ),
    ).toBeNull();
    expect(
      reRequestRef({
        type: "team",
        teamId: "team_platform",
        kind: "ask",
        name: "Platform",
        state: "awaiting",
        previousState: null,
        viaTeamId: null,
        canApprove: false,
        requiredByPolicy: false,
      }),
    ).toBeNull();
  });
});
