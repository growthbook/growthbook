import {
  changedEnvironmentUploads,
  getEnvironmentUploadVersion,
  getEnvironmentsUsingUpload,
  getUsedUploadVersions,
  withEnvironmentOverride,
  withUploadVersion,
} from "../src/util/saved-groups";

const group = {
  currentUploadVersion: 12,
  environmentOverrides: {
    staging: { uploadVersion: 13 },
    dev: { uploadVersion: 13 },
    qa: { uploadVersion: null },
  },
};

describe("getEnvironmentUploadVersion", () => {
  it("uses the environment's own upload", () => {
    expect(getEnvironmentUploadVersion(group, "staging")).toBe(13);
  });

  it("uses the default for an environment without an override", () => {
    expect(getEnvironmentUploadVersion(group, "production")).toBe(12);
  });

  it("returns null for an environment with no IDs", () => {
    expect(getEnvironmentUploadVersion(group, "qa")).toBeNull();
  });

  it("returns null when the group has no upload yet", () => {
    expect(getEnvironmentUploadVersion({}, "production")).toBeNull();
  });

  it("uses the override even when the group has no default", () => {
    expect(
      getEnvironmentUploadVersion(
        { environmentOverrides: { dev: { uploadVersion: 2 } } },
        "dev",
      ),
    ).toBe(2);
  });
});

describe("getUsedUploadVersions", () => {
  it("lists the default and each override once, without no-ID overrides", () => {
    expect(getUsedUploadVersions(group).sort()).toEqual([12, 13]);
  });

  it("is empty for a group without uploads", () => {
    expect(getUsedUploadVersions({})).toEqual([]);
  });
});

describe("getEnvironmentsUsingUpload", () => {
  it("lists the environments whose override uses the upload", () => {
    expect(getEnvironmentsUsingUpload(group, 13)).toEqual(["staging", "dev"]);
  });

  it("doesn't count environments that use it through the default", () => {
    expect(getEnvironmentsUsingUpload(group, 12)).toEqual([]);
  });
});

describe("withEnvironmentOverride", () => {
  it("sets one environment's override and keeps the others", () => {
    expect(
      withEnvironmentOverride(group.environmentOverrides, "dev", {
        uploadVersion: 12,
      }),
    ).toEqual({
      staging: { uploadVersion: 13 },
      dev: { uploadVersion: 12 },
      qa: { uploadVersion: null },
    });
  });

  it("removes an override so the environment uses the default", () => {
    expect(
      withEnvironmentOverride(group.environmentOverrides, "qa", null),
    ).toEqual({ staging: { uploadVersion: 13 }, dev: { uploadVersion: 13 } });
  });

  it("starts from no overrides", () => {
    expect(
      withEnvironmentOverride(undefined, "dev", { uploadVersion: null }),
    ).toEqual({ dev: { uploadVersion: null } });
  });

  it("doesn't change the overrides it was given", () => {
    const overrides = { dev: { uploadVersion: 1 } };
    withEnvironmentOverride(overrides, "dev", null);
    expect(overrides).toEqual({ dev: { uploadVersion: 1 } });
  });
});

describe("withUploadVersion", () => {
  it("sets the default and keeps the overrides", () => {
    expect(withUploadVersion(group, 14, null)).toEqual({
      currentUploadVersion: 14,
      environmentOverrides: group.environmentOverrides,
    });
  });

  it("sets only the given environments and keeps the default", () => {
    expect(withUploadVersion(group, 14, ["production", "qa"])).toEqual({
      currentUploadVersion: 12,
      environmentOverrides: {
        staging: { uploadVersion: 13 },
        dev: { uploadVersion: 13 },
        qa: { uploadVersion: 14 },
        production: { uploadVersion: 14 },
      },
    });
  });
});

describe("changedEnvironmentUploads", () => {
  it("lists environments a draft moves to another upload", () => {
    expect(
      changedEnvironmentUploads(group, {
        ...group,
        environmentOverrides: {
          ...group.environmentOverrides,
          staging: { uploadVersion: 14 },
        },
      }),
    ).toEqual([{ environment: "staging", version: 14 }]);
  });

  it("lists environments going back to the default", () => {
    expect(
      changedEnvironmentUploads(group, {
        ...group,
        environmentOverrides: { dev: { uploadVersion: 13 } },
      }),
    ).toEqual([
      { environment: "staging", version: 12 },
      { environment: "qa", version: 12 },
    ]);
  });

  it("skips overrides that end up on the same upload, and no IDs", () => {
    expect(
      changedEnvironmentUploads(
        { currentUploadVersion: 12 },
        {
          currentUploadVersion: 12,
          environmentOverrides: {
            dev: { uploadVersion: 12 },
            qa: { uploadVersion: null },
          },
        },
      ),
    ).toEqual([]);
  });
});
