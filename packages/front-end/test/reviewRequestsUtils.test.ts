import type { ReviewViewReviewer } from "@/components/Notifications/types";
import { compactAge, reRequestRef } from "@/components/ReviewRequests/utils";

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

describe("compactAge", () => {
  const now = Date.parse("2026-10-27T12:00:00Z");
  const ago = (ms: number) => new Date(now - ms);
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  it("says now for under a minute, and for a clock that runs ahead", () => {
    expect(compactAge(ago(0), now)).toBe("now");
    expect(compactAge(ago(59_000), now)).toBe("now");
    expect(compactAge(ago(-5 * MIN), now)).toBe("now");
  });

  it("uses one unit with no suffix", () => {
    expect(compactAge(ago(5 * MIN), now)).toBe("5m");
    expect(compactAge(ago(2 * HOUR + 59 * MIN), now)).toBe("2h");
    expect(compactAge(ago(4 * DAY), now)).toBe("4d");
    expect(compactAge(ago(6 * DAY + 23 * HOUR), now)).toBe("6d");
    expect(compactAge(ago(7 * DAY), now)).toBe("1w");
    expect(compactAge(ago(400 * DAY), now)).toBe("1y");
  });

  it("takes an ISO string", () => {
    expect(compactAge("2026-10-27T07:00:00Z", now)).toBe("5h");
  });
});
