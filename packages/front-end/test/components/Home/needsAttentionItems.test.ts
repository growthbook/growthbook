import type { SafeRolloutInterface } from "shared/types/safe-rollout";
import type { ExperimentHealthSettings } from "shared/types/experiment";
import {
  buildNeedsAttention,
  fromExperiment,
  fromRevision,
  fromSafeRollout,
  paginate,
  predatesCurrentFlag,
} from "@/components/Home/needsAttentionItems";

const ME = "u_me";

const experiment = (
  overrides: Partial<Parameters<typeof fromExperiment>[0]> = {},
): Parameters<typeof fromExperiment>[0] => ({
  id: "exp_1",
  name: "Checkout button",
  status: "running",
  archived: false,
  owner: "u_priya",
  project: "prj_web",
  dateUpdated: "2026-11-20T10:00:00.000Z",
  ...overrides,
});

describe("fromExperiment", () => {
  it("maps a health issue to Unhealthy with the indicator's reason", () => {
    const item = fromExperiment(
      experiment(),
      () => ({
        needsAttention: true,
        decisionCategory: "has-issue",
        detailedStatus: "No data",
        tooltip: "No users have been exposed yet.",
      }),
      ME,
    );
    expect(item).toEqual({
      key: "exp:exp_1",
      type: "experiment",
      name: "Checkout button",
      href: "/experiment/exp_1",
      status: "unhealthy",
      reason: "No data",
      summary: "No users have been exposed yet.",
      ownerId: "u_priya",
      projectId: "prj_web",
      updated: Date.parse("2026-11-20T10:00:00.000Z"),
    });
  });

  it("maps a ship decision to Ship now and a rollback to Roll back now", () => {
    const ship = fromExperiment(
      experiment(),
      () => ({
        needsAttention: true,
        decisionCategory: "ready-for-action",
        detailedStatus: "Ship now",
        resultStatus: { status: "ship-now" },
      }),
      ME,
    );
    expect(ship?.status).toBe("ship-now");
    expect(ship?.summary).toBe(
      "Results are conclusive and a ship decision is waiting on you.",
    );

    const rollback = fromExperiment(
      experiment(),
      () => ({
        needsAttention: true,
        decisionCategory: "ready-for-action",
        detailedStatus: "Roll back now",
        resultStatus: { status: "rollback-now" },
      }),
      ME,
    );
    expect(rollback?.status).toBe("rollback-now");
  });

  it("maps a result that is ready for review to Needs decision, not Ship now", () => {
    for (const status of [
      "ready-for-review",
      "scheduled-end-review",
    ] as const) {
      const item = fromExperiment(
        experiment(),
        () => ({
          needsAttention: true,
          decisionCategory: "ready-for-action",
          detailedStatus: "Ready for review",
          resultStatus: { status },
        }),
        ME,
      );
      expect(item).toMatchObject({
        status: "needs-decision",
        reason: "Ready for review",
      });
    }
  });

  it("skips running experiments that are still collecting data", () => {
    expect(
      fromExperiment(
        experiment(),
        () => ({ needsAttention: false, decisionCategory: "collecting-data" }),
        ME,
      ),
    ).toBeNull();
  });

  it("skips archived experiments even when they need attention", () => {
    expect(
      fromExperiment(
        experiment({ archived: true }),
        () => ({ needsAttention: true, decisionCategory: "has-issue" }),
        ME,
      ),
    ).toBeNull();
  });

  it("lists your own drafts as Not started, but not someone else's", () => {
    const mine = fromExperiment(
      experiment({ status: "draft", owner: ME, project: undefined }),
      () => ({}),
      ME,
    );
    expect(mine).toMatchObject({
      status: "draft",
      reason: "Not started",
      projectId: null,
    });
    expect(
      fromExperiment(
        experiment({ status: "draft", owner: ME, project: "" }),
        () => ({}),
        ME,
      )?.projectId,
    ).toBeNull();
    expect(
      fromExperiment(experiment({ status: "draft" }), () => ({}), ME),
    ).toBeNull();
  });

  it("skips stopped experiments", () => {
    expect(
      fromExperiment(
        experiment({ status: "stopped", owner: ME }),
        () => ({ needsAttention: true }),
        ME,
      ),
    ).toBeNull();
  });
});

type RevisionInput = Parameters<typeof fromRevision>[0];
const meta = {
  project: "prj_web",
  owner: "u_priya",
  archived: false,
  version: 7,
  dateCreated: new Date("2026-10-01T00:00:00.000Z"),
};
const revision = (overrides: Partial<RevisionInput> = {}): RevisionInput => ({
  featureId: "checkout-v2",
  version: 4,
  status: "pending-review",
  createdBy: { type: "dashboard", id: "u_jake", email: "j@x.io", name: "Jake" },
  dateCreated: new Date("2026-11-01T00:00:00.000Z"),
  dateUpdated: new Date("2026-11-02T00:00:00.000Z"),
  ...overrides,
});

describe("predatesCurrentFlag", () => {
  const meta = { dateCreated: new Date("2026-11-20T00:00:00.000Z") };

  it("is true for something made before a Feature Flag that reused the key", () => {
    expect(
      predatesCurrentFlag(meta, new Date("2026-11-19T00:00:00.000Z")),
    ).toBe(true);
  });

  it("is false for something made with or after the current Feature Flag", () => {
    expect(predatesCurrentFlag(meta, meta.dateCreated)).toBe(false);
    expect(predatesCurrentFlag(meta, "2026-11-21T00:00:00.000Z")).toBe(false);
  });
});

describe("fromRevision", () => {
  it("maps a pending review to Needs review linked to that revision", () => {
    expect(fromRevision(revision(), meta, ME)).toEqual({
      key: "rev:checkout-v2:4",
      type: "feature-flag",
      name: "checkout-v2",
      href: "/features/checkout-v2?v=4",
      status: "needs-review",
      reason: "Review requested",
      summary: "A change is waiting for approval before it goes live.",
      ownerId: "u_priya",
      projectId: "prj_web",
      updated: Date.parse("2026-11-02T00:00:00.000Z"),
    });
  });

  it.each([
    ["draft", "Not published"],
    ["approved", "Approved, not published"],
    ["changes-requested", "Changes requested"],
  ] as const)(
    "lists your own %s revision as a Draft (%s)",
    (status, reason) => {
      const mine = revision({
        status,
        createdBy: { type: "dashboard", id: ME, email: "me@x.io", name: "Me" },
      });
      expect(fromRevision(mine, meta, ME)).toMatchObject({
        status: "draft",
        reason,
      });
    },
  );

  it("skips someone else's draft", () => {
    expect(fromRevision(revision({ status: "draft" }), meta, ME)).toBeNull();
  });

  it("skips published revisions", () => {
    expect(
      fromRevision(revision({ status: "published" }), meta, ME),
    ).toBeNull();
  });

  it("skips archived, unreadable, and re-created Feature Flags", () => {
    expect(
      fromRevision(revision(), { ...meta, archived: true }, ME),
    ).toBeNull();
    expect(fromRevision(revision(), undefined, ME)).toBeNull();
    expect(
      fromRevision(
        revision(),
        { ...meta, dateCreated: new Date("2026-11-15T00:00:00.000Z") },
        ME,
      ),
    ).toBeNull();
  });
});

const NOW = Date.parse("2026-12-03T12:00:00.000Z");
const health: ExperimentHealthSettings = {
  decisionFrameworkEnabled: true,
  srmThreshold: 0.001,
  multipleExposureMinPercent: 0.01,
  clusterIssueMinPercent: 0.01,
  experimentMinLengthDays: 7,
};
const flagMeta = {
  dateCreated: new Date("2026-11-01T12:00:00.000Z"),
  owner: "u_priya",
  project: "prj_web",
  archived: false,
  version: 7,
};
const safeRollout = (
  overrides: Partial<SafeRolloutInterface> = {},
): SafeRolloutInterface => ({
  id: "sr_1",
  organization: "org_1",
  dateCreated: new Date("2026-11-25T12:00:00.000Z"),
  dateUpdated: new Date("2026-11-30T12:00:00.000Z"),
  featureId: "checkout-v2",
  status: "running",
  startedAt: new Date("2026-11-30T12:00:00.000Z"),
  maxDuration: { amount: 7, unit: "days" },
  datasourceId: "ds_1",
  exposureQueryId: "eq_1",
  guardrailMetricIds: ["met_1"],
  autoRollback: false,
  autoSnapshots: true,
  rampUpSchedule: { enabled: false, step: 0, steps: [], rampUpCompleted: true },
  analysisSummary: {
    snapshotId: "snp_1",
    health: { srm: 0.5, multipleExposures: 0, totalUsers: 20000 },
  },
  ...overrides,
});

describe("fromSafeRollout", () => {
  it("skips a healthy Safe Rollout with time left", () => {
    expect(fromSafeRollout(safeRollout(), flagMeta, health, NOW)).toBeNull();
  });

  it("maps a failed health check to Unhealthy, linked to the live version", () => {
    const sr = safeRollout({
      analysisSummary: {
        snapshotId: "snp_1",
        health: { srm: 0.0000001, multipleExposures: 0, totalUsers: 20000 },
      },
    });
    expect(fromSafeRollout(sr, flagMeta, health, NOW)).toEqual({
      key: "sr:sr_1",
      type: "feature-flag",
      name: "checkout-v2",
      href: "/features/checkout-v2?v=7",
      status: "unhealthy",
      reason: "Safe Rollout health check failed",
      summary:
        "A health check failed. Results may not be trustworthy until it's fixed.",
      ownerId: "u_priya",
      projectId: "prj_web",
      updated: Date.parse("2026-11-30T12:00:00.000Z"),
    });
  });

  it("maps a Safe Rollout past its planned duration to Needs decision", () => {
    const sr = safeRollout({
      startedAt: new Date("2026-11-30T12:00:00.000Z"),
      maxDuration: { amount: 2, unit: "days" },
    });
    expect(fromSafeRollout(sr, flagMeta, health, NOW)).toMatchObject({
      status: "needs-decision",
      reason: "Reached its planned duration",
    });
  });

  it("flags a Safe Rollout with no users as Unhealthy, before and after its duration", () => {
    const noUsers = {
      analysisSummary: {
        snapshotId: "snp_1",
        health: { srm: 0.5, multipleExposures: 0, totalUsers: 0 },
      },
    };
    const expected = { status: "unhealthy", reason: "No data collected" };
    expect(
      fromSafeRollout(safeRollout(noUsers), flagMeta, health, NOW),
    ).toMatchObject(expected);
    const due = safeRollout({
      ...noUsers,
      maxDuration: { amount: 2, unit: "days" },
    });
    expect(fromSafeRollout(due, flagMeta, health, NOW)).toMatchObject(expected);
  });

  it("maps a losing guardrail to Roll back now", () => {
    const sr = safeRollout({
      analysisSummary: {
        snapshotId: "snp_1",
        health: { srm: 0.5, multipleExposures: 0, totalUsers: 20000 },
        resultsStatus: {
          settings: { sequentialTesting: true },
          variations: [
            {
              variationId: "1",
              guardrailMetrics: { met_1: { status: "lost" } },
            },
          ],
        },
      },
    });
    expect(fromSafeRollout(sr, flagMeta, health, NOW)).toMatchObject({
      status: "rollback-now",
      reason: "A guardrail metric is failing",
      summary: "A guardrail metric is failing. Roll this Safe Rollout back.",
    });
  });

  it("never asks for a decision on a ramp schedule's monitoring", () => {
    const sr = safeRollout({
      rampScheduleId: "rs_1",
      startedAt: new Date("2026-08-01T12:00:00.000Z"),
      maxDuration: { amount: 90, unit: "days" },
    });
    expect(fromSafeRollout(sr, flagMeta, health, NOW)).toBeNull();
  });

  it("never asks to roll back a ramp schedule's monitoring, since the ramp pauses", () => {
    const sr = safeRollout({
      rampScheduleId: "rs_1",
      analysisSummary: {
        snapshotId: "snp_1",
        health: { srm: 0.5, multipleExposures: 0, totalUsers: 20000 },
        resultsStatus: {
          settings: { sequentialTesting: true },
          variations: [
            {
              variationId: "1",
              guardrailMetrics: { met_1: { status: "lost" } },
            },
          ],
        },
      },
    });
    expect(fromSafeRollout(sr, flagMeta, health, NOW)).toBeNull();
  });

  it("skips a Safe Rollout left over from a deleted flag with the same key", () => {
    const due = safeRollout({ maxDuration: { amount: 1, unit: "days" } });
    const recreated = {
      ...flagMeta,
      dateCreated: new Date("2026-11-28T12:00:00.000Z"),
    };
    expect(fromSafeRollout(due, recreated, health, NOW)).toBeNull();
  });

  it("honors the duration unit", () => {
    const weeks = safeRollout({ maxDuration: { amount: 1, unit: "weeks" } });
    const hours = safeRollout({ maxDuration: { amount: 48, unit: "hours" } });
    expect(fromSafeRollout(weeks, flagMeta, health, NOW)).toBeNull();
    expect(fromSafeRollout(hours, flagMeta, health, NOW)?.status).toBe(
      "needs-decision",
    );
  });

  it("skips Safe Rollouts that are no longer running", () => {
    const done = safeRollout({
      status: "released",
      maxDuration: { amount: 1, unit: "days" },
    });
    expect(fromSafeRollout(done, flagMeta, health, NOW)).toBeNull();
  });

  it("skips Safe Rollouts whose Feature Flag is missing or archived", () => {
    const due = safeRollout({ maxDuration: { amount: 1, unit: "days" } });
    expect(fromSafeRollout(due, undefined, health, NOW)).toBeNull();
    expect(
      fromSafeRollout(due, { ...flagMeta, archived: true }, health, NOW),
    ).toBeNull();
  });
});

describe("buildNeedsAttention", () => {
  const input = (
    overrides: Partial<Parameters<typeof buildNeedsAttention>[0]> = {},
  ): Parameters<typeof buildNeedsAttention>[0] => ({
    experiments: [],
    indicatorFor: () => ({}),
    revisions: [],
    safeRollouts: [],
    featureMeta: new Map(),
    healthSettings: health,
    userId: ME,
    project: "",
    now: NOW,
    ...overrides,
  });

  const shipNow = {
    needsAttention: true,
    decisionCategory: "ready-for-action",
  } as const;
  const unhealthy = {
    needsAttention: true,
    decisionCategory: "has-issue",
  } as const;

  it("orders by status rank, then newest first, then key", () => {
    const experiments = [
      experiment({ id: "a_ship_old", dateUpdated: "2026-11-01T00:00:00.000Z" }),
      experiment({
        id: "b_draft",
        status: "draft",
        owner: ME,
        dateUpdated: "2026-12-01T00:00:00.000Z",
      }),
      experiment({ id: "c_ship_new", dateUpdated: "2026-11-20T00:00:00.000Z" }),
      experiment({ id: "d_sick", dateUpdated: "2026-10-01T00:00:00.000Z" }),
      experiment({ id: "f_ship_tie", dateUpdated: "2026-11-01T00:00:00.000Z" }),
      experiment({ id: "e_ship_tie", dateUpdated: "2026-11-01T00:00:00.000Z" }),
    ];
    const items = buildNeedsAttention(
      input({
        experiments,
        indicatorFor: (e) => (e.id === "d_sick" ? unhealthy : shipNow),
        revisions: [revision()],
        featureMeta: new Map([["checkout-v2", meta]]),
      }),
    );
    expect(items.map((i) => i.key)).toEqual([
      "exp:d_sick",
      "exp:c_ship_new",
      "exp:a_ship_old",
      "exp:e_ship_tie",
      "exp:f_ship_tie",
      "rev:checkout-v2:4",
      "exp:b_draft",
    ]);
  });

  it("keeps only the selected Project's items", () => {
    const items = buildNeedsAttention(
      input({
        experiments: [
          experiment({ id: "web" }),
          experiment({ id: "app", project: "prj_app" }),
          experiment({ id: "none", project: "" }),
        ],
        indicatorFor: () => shipNow,
        project: "prj_app",
      }),
    );
    expect(items.map((i) => i.key)).toEqual(["exp:app"]);
  });

  it("reads the status indicator only for running, unarchived experiments", () => {
    const indicatorFor = vi.fn<(e: { id: string }) => typeof shipNow>(
      () => shipNow,
    );
    buildNeedsAttention(
      input({
        experiments: [
          experiment({ id: "run" }),
          experiment({ id: "old", archived: true }),
          experiment({ id: "new", status: "draft", owner: ME }),
          experiment({ id: "done", status: "stopped" }),
        ],
        indicatorFor,
      }),
    );
    expect(indicatorFor.mock.calls.map(([e]) => e.id)).toEqual(["run"]);
  });

  it("treats nothing as yours when there is no signed-in user", () => {
    const items = buildNeedsAttention(
      input({
        userId: null,
        experiments: [experiment({ status: "draft", owner: "" })],
        revisions: [
          revision({
            status: "draft",
            createdBy: { type: "api_key", apiKey: "key_1" },
          }),
        ],
        featureMeta: new Map([["checkout-v2", meta]]),
      }),
    );
    expect(items).toEqual([]);
  });

  it("finds a Safe Rollout's Feature Flag by its id", () => {
    const due = safeRollout({ maxDuration: { amount: 1, unit: "days" } });
    const items = buildNeedsAttention(
      input({
        safeRollouts: [due],
        featureMeta: new Map([["checkout-v2", flagMeta]]),
      }),
    );
    expect(items.map((i) => i.key)).toEqual(["sr:sr_1"]);
  });
});

describe("paginate", () => {
  const thirteen = Array.from({ length: 13 }, (_, i) => i + 1);

  it("returns the requested page with its range", () => {
    expect(paginate(thirteen, 3)).toEqual({
      rows: [13],
      page: 3,
      pageCount: 3,
      first: 13,
      last: 13,
      total: 13,
    });
  });

  it("clamps to the last page when the list shrinks", () => {
    expect(paginate(thirteen.slice(0, 5), 3)).toEqual({
      rows: [1, 2, 3, 4, 5],
      page: 1,
      pageCount: 1,
      first: 1,
      last: 5,
      total: 5,
    });
  });

  it("reports an empty range for an empty list", () => {
    expect(paginate([], 2)).toEqual({
      rows: [],
      page: 1,
      pageCount: 1,
      first: 0,
      last: 0,
      total: 0,
    });
  });
});
