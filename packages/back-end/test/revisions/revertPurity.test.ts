import {
  isMergedRevisionOf,
  isPureRevertRevision,
  proposedChangesOnlyRestore,
  verifyRevertedFrom,
} from "back-end/src/revisions/revertPurity";

// State the target revision left behind when it was published.
const TARGET = {
  value: "off",
  rules: [{ id: "r1", enabled: false }],
  description: "original",
  archived: false,
};

const op = (path: string, value: unknown) => ({
  op: "replace" as const,
  path,
  value,
});

describe("proposedChangesOnlyRestore", () => {
  it("accepts a change set that restores target values exactly", () => {
    expect(
      proposedChangesOnlyRestore(
        [op("/value", "off"), op("/rules", [{ id: "r1", enabled: false }])],
        TARGET,
      ),
    ).toBe(true);
  });

  it("accepts a subset of the target's fields", () => {
    expect(proposedChangesOnlyRestore([op("/value", "off")], TARGET)).toBe(
      true,
    );
  });

  it("rejects a change set carrying an edited value", () => {
    expect(proposedChangesOnlyRestore([op("/value", "maybe")], TARGET)).toBe(
      false,
    );
  });

  it("rejects a mixed revert plus edit", () => {
    expect(
      proposedChangesOnlyRestore(
        [op("/value", "off"), op("/description", "sneaky edit")],
        TARGET,
      ),
    ).toBe(false);
  });

  it("rejects deep-equal-looking but different structures", () => {
    expect(
      proposedChangesOnlyRestore(
        [op("/rules", [{ id: "r1", enabled: true }])],
        TARGET,
      ),
    ).toBe(false);
  });

  it("accepts clearing a field the target doesn't have", () => {
    expect(proposedChangesOnlyRestore([op("/schema", null)], TARGET)).toBe(
      true,
    );
  });

  it("accepts restoring a falsy value", () => {
    expect(proposedChangesOnlyRestore([op("/archived", false)], TARGET)).toBe(
      true,
    );
  });

  it("rejects setting a field absent from the target", () => {
    expect(proposedChangesOnlyRestore([op("/newField", "x")], TARGET)).toBe(
      false,
    );
  });

  it("rejects an empty change set", () => {
    expect(proposedChangesOnlyRestore([], TARGET)).toBe(false);
  });

  it("rejects non-value ops", () => {
    expect(
      proposedChangesOnlyRestore([{ op: "remove", path: "/value" }], TARGET),
    ).toBe(false);
    expect(
      proposedChangesOnlyRestore(
        [{ op: "move", from: "/value", path: "/description" }],
        TARGET,
      ),
    ).toBe(false);
  });

  it("rejects nested paths rather than guessing at nested equality", () => {
    expect(
      proposedChangesOnlyRestore([op("/rules/0/enabled", false)], TARGET),
    ).toBe(false);
  });
});

/**
 * `revertedFrom` is client-supplied, so purity must be judged against a state
 * that was actually LIVE. Without the status check, draft B naming draft A as
 * its target passes purity against A's never-published values — turning
 * draft + revert authority into arbitrary publish authority.
 */
describe("isPureRevertRevision — target status", () => {
  const LIVE = { value: "off", description: "original" };

  function ctx(targetStatus: string) {
    return {
      models: {
        revisions: {
          getById: jest.fn(async () => ({
            id: "rev_target",
            status: targetStatus,
            target: {
              type: "config",
              id: "cfg1",
              snapshot: LIVE,
              proposedChanges: [],
            },
          })),
        },
      },
    } as unknown as Parameters<typeof isPureRevertRevision>[0];
  }

  const draft = {
    id: "rev_b",
    revertedFrom: "rev_target",
    target: {
      type: "config",
      id: "cfg1",
      snapshot: { value: "on", description: "original" },
      proposedChanges: [op("/value", "off")],
    },
  } as unknown as Parameters<typeof isPureRevertRevision>[1];

  it("accepts a restoration of a merged (published) revision", async () => {
    expect(await isPureRevertRevision(ctx("merged"), draft)).toBe(true);
  });

  it.each(["draft", "pending-review", "approved", "discarded"])(
    "refuses a target in %s — its values were never live",
    async (status) => {
      expect(await isPureRevertRevision(ctx(status), draft)).toBe(false);
    },
  );
});

describe("isMergedRevisionOf", () => {
  const revision = (overrides: Record<string, unknown> = {}) =>
    ({
      id: "rev_1",
      status: "merged",
      target: { type: "saved-group", id: "grp_1" },
      ...overrides,
    }) as unknown as Parameters<typeof isMergedRevisionOf>[0];

  it("accepts a merged revision of the same entity", () => {
    expect(isMergedRevisionOf(revision(), "saved-group", "grp_1")).toBe(true);
  });

  it("rejects a missing revision", () => {
    expect(isMergedRevisionOf(null, "saved-group", "grp_1")).toBe(false);
    expect(isMergedRevisionOf(undefined, "saved-group", "grp_1")).toBe(false);
  });

  it.each(["draft", "pending-review", "approved", "discarded"])(
    "rejects a revision in %s",
    (status) => {
      expect(
        isMergedRevisionOf(revision({ status }), "saved-group", "grp_1"),
      ).toBe(false);
    },
  );

  it("rejects a revision of another entity", () => {
    expect(isMergedRevisionOf(revision(), "saved-group", "grp_2")).toBe(false);
    expect(
      isMergedRevisionOf(
        revision({ target: { type: "config", id: "grp_1" } }),
        "saved-group",
        "grp_1",
      ),
    ).toBe(false);
  });
});

describe("verifyRevertedFrom", () => {
  function ctx(found: unknown) {
    const getByIdReadable = jest.fn(async () => found);
    return {
      getByIdReadable,
      context: {
        models: { revisions: { getByIdReadable } },
      } as unknown as Parameters<typeof verifyRevertedFrom>[0],
    };
  }

  const merged = {
    id: "rev_1",
    status: "merged",
    target: { type: "constant", id: "const_1" },
  };

  it("keeps an id that names a merged revision of the entity", async () => {
    const { context } = ctx(merged);
    expect(
      await verifyRevertedFrom(context, {
        revertedFrom: "rev_1",
        entityType: "constant",
        entityId: "const_1",
      }),
    ).toBe("rev_1");
  });

  it("drops an id that resolves to nothing", async () => {
    const { context } = ctx(null);
    expect(
      await verifyRevertedFrom(context, {
        revertedFrom: "rev_missing",
        entityType: "constant",
        entityId: "const_1",
      }),
    ).toBeUndefined();
  });

  it("drops an id of an unpublished revision", async () => {
    const { context } = ctx({ ...merged, status: "draft" });
    expect(
      await verifyRevertedFrom(context, {
        revertedFrom: "rev_1",
        entityType: "constant",
        entityId: "const_1",
      }),
    ).toBeUndefined();
  });

  it("drops an id of another entity's revision", async () => {
    const { context } = ctx(merged);
    expect(
      await verifyRevertedFrom(context, {
        revertedFrom: "rev_1",
        entityType: "constant",
        entityId: "const_2",
      }),
    ).toBeUndefined();
  });

  it("does no lookup when no id is given", async () => {
    const { context, getByIdReadable } = ctx(merged);
    expect(
      await verifyRevertedFrom(context, {
        entityType: "constant",
        entityId: "const_1",
      }),
    ).toBeUndefined();
    expect(getByIdReadable).not.toHaveBeenCalled();
  });
});
