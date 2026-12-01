import { mergePinOf } from "back-end/src/revisions/mergePin";

describe("mergePinOf", () => {
  const mergedAt = new Date("2026-11-01T10:00:00Z");
  const commentedAt = new Date("2026-11-01T10:05:00Z");

  it("pins the merge date, not dateUpdated, which a later comment moves", () => {
    expect(
      mergePinOf({
        resolution: { action: "merged", userId: "u_1", dateCreated: mergedAt },
        dateUpdated: commentedAt,
      }),
    ).toEqual({ mergedAt });
  });

  it("falls back to dateUpdated for a merge recorded without a date", () => {
    expect(mergePinOf({ dateUpdated: commentedAt })).toEqual({
      mergedAt: commentedAt,
    });
  });
});
