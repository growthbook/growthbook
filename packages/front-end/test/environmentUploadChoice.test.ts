import { describe, expect, it } from "vitest";
import {
  environmentUploadChoice,
  environmentUploadOverride,
} from "@/components/SavedGroups/RemoteGroupUploadTargets";

describe("environmentUploadChoice", () => {
  it("follows the default when there is no override", () => {
    expect(environmentUploadChoice(undefined)).toEqual({ type: "default" });
  });

  it("loads no IDs for an override with no version", () => {
    expect(environmentUploadChoice({ uploadVersion: null })).toEqual({
      type: "none",
    });
  });

  it("uses the override's version", () => {
    expect(environmentUploadChoice({ uploadVersion: 3 })).toEqual({
      type: "own",
      version: 3,
    });
  });
});

describe("environmentUploadOverride", () => {
  it("removes the override to follow the default", () => {
    expect(environmentUploadOverride({ type: "default" })).toBeNull();
  });

  it("stores no IDs as a null version", () => {
    expect(environmentUploadOverride({ type: "none" })).toEqual({
      uploadVersion: null,
    });
  });

  it("stores the chosen version", () => {
    expect(environmentUploadOverride({ type: "own", version: 3 })).toEqual({
      uploadVersion: 3,
    });
  });

  it("follows the default until a version is chosen", () => {
    expect(
      environmentUploadOverride({ type: "own", version: null }),
    ).toBeNull();
  });

  it("round-trips every stored override", () => {
    for (const override of [{ uploadVersion: null }, { uploadVersion: 5 }]) {
      expect(
        environmentUploadOverride(environmentUploadChoice(override)),
      ).toEqual(override);
    }
  });
});
