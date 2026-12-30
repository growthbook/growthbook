import { getSafeRolloutResultStatus } from "shared/enterprise";
import type {
  SafeRolloutInterface,
  SafeRolloutSnapshotAnalysis,
} from "shared/types/safe-rollout";
import { computeResultsStatus } from "back-end/src/services/experiments";
import type { ReqContext } from "back-end/types/request";
import { factMetricFactory } from "../factories/FactMetric.factory";
import { connectTestMongo, disconnectTestMongo } from "../test-helpers";

const metrics = ["m_ok", "m_losing", "m_missing"].map((id) =>
  factMetricFactory.build({ id }),
);
const context = {
  org: { id: "org_1", settings: {} },
  permissions: { canReadMultiProjectResource: () => true },
  models: {
    factMetrics: { getAll: async () => metrics },
    metricGroups: { getAll: async () => [] },
    projects: { getById: async () => null },
  },
} as unknown as ReqContext;

const baseline = { value: 1000, cr: 1, users: 1000 };
const measured = (effect: number) => ({
  value: 1000 * (1 + effect),
  cr: 1 + effect,
  users: 1000,
  ci: [effect - 0.01, effect + 0.01],
  ciAdjusted: [effect - 0.01, effect + 0.01],
  expected: effect,
  chanceToWin: effect < 0 ? 0 : 1,
  pValue: 0.0001,
  pValueAdjusted: 0.0001,
});
const missing = {
  value: 0,
  cr: 0,
  users: 0,
  computeFailed: true,
  queryFailed: true,
  errorMessage: "column not found",
};

async function decide(guardrails: Record<string, object>) {
  const analysis = {
    settings: { statsEngine: "frequentist", differenceType: "relative" },
    results: [
      {
        name: "All",
        srm: 1,
        variations: [
          {
            users: 1000,
            metrics: Object.fromEntries(
              Object.entries(guardrails).map(([id, result]) => [
                id,
                result === missing ? missing : baseline,
              ]),
            ),
          },
          { users: 1000, metrics: guardrails },
        ],
      },
    ],
  } as unknown as SafeRolloutSnapshotAnalysis;
  const safeRollout = {
    id: "sr_1",
    guardrailMetricIds: Object.keys(guardrails),
    startedAt: new Date(),
  } as unknown as SafeRolloutInterface;

  const resultsStatus = await computeResultsStatus({
    context,
    analysis,
    experiment: safeRollout,
  });
  const decision = getSafeRolloutResultStatus({
    safeRollout: {
      ...safeRollout,
      analysisSummary: {
        snapshotId: "snp_1",
        health: { srm: 1, multipleExposures: 0, totalUsers: 2000 },
        resultsStatus,
      },
    } as SafeRolloutInterface,
    healthSettings: {
      decisionFrameworkEnabled: true,
      srmThreshold: 0.001,
      multipleExposureMinPercent: 0.01,
      experimentMinLengthDays: 0,
    },
    daysLeft: 0,
  });
  return {
    guardrails: resultsStatus?.variations[0].guardrailMetrics,
    decision: decision?.status,
  };
}

describe("computeResultsStatus with a guardrail that has no result", () => {
  beforeAll(connectTestMongo);
  afterAll(disconnectTestMongo);

  it("still rolls back when another guardrail is losing", async () => {
    expect(
      await decide({ m_losing: measured(-0.2), m_missing: missing }),
    ).toEqual({
      guardrails: {
        m_losing: { status: "lost" },
        m_missing: { status: "errored" },
      },
      decision: "rollback-now",
    });
  });

  it("does not ship when the other guardrails are fine", async () => {
    expect(await decide({ m_ok: measured(0.2) })).toMatchObject({
      decision: "ship-now",
    });
    const { guardrails, decision } = await decide({
      m_ok: measured(0.2),
      m_missing: missing,
    });
    expect(guardrails?.m_missing).toEqual({ status: "errored" });
    expect(decision).toBe("data-incomplete");
  });
});
