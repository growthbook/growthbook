import { MinimalFeatureRevisionInterface } from "shared/types/feature-revision";
import { findOwnDraft } from "@/hooks/useDefaultDraft";

const by = (id: string) => ({
  type: "dashboard" as const,
  id,
  email: `${id}@example.com`,
  name: id,
});

const revision = (
  version: number,
  overrides: Partial<MinimalFeatureRevisionInterface> = {},
): MinimalFeatureRevisionInterface => ({
  version,
  status: "draft",
  createdBy: by("me"),
  comment: "",
  datePublished: null,
  dateUpdated: new Date(),
  ...overrides,
});

describe("findOwnDraft", () => {
  it("picks the user's newest open draft", () => {
    expect(findOwnDraft([revision(5), revision(4)], "me")).toBe(5);
  });

  it("never picks someone else's, even one the user contributed to", () => {
    const theirs = revision(5, {
      createdBy: by("them"),
      contributors: ["me"],
    });
    expect(findOwnDraft([theirs], "me")).toBeNull();
    expect(findOwnDraft([theirs, revision(4)], "me")).toBe(4);
  });

  it("skips closed drafts and ones a scheduled publish locks", () => {
    const locked = revision(6, {
      status: "approved",
      autoPublishOnApproval: true,
      scheduledPublishAt: new Date(Date.now() + 3600_000),
      scheduledPublishLockEdits: true,
    });
    const revisions = [locked, revision(5, { status: "published" })];
    expect(findOwnDraft(revisions, "me")).toBeNull();
  });
});
