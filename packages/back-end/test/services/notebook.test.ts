import type {
  ExperimentSnapshotAnalysisSettings,
  ExperimentSnapshotSettings,
} from "shared/types/experiment-snapshot";
import { PythonShell } from "python-shell";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { getFactTableMap } from "back-end/src/models/FactTableModel";
import { getMetricMap } from "back-end/src/models/MetricModel";
import { generateNotebook } from "back-end/src/services/notebook";
import type { ReqContext } from "back-end/types/request";

jest.mock("python-shell", () => ({
  PythonShell: { runString: jest.fn() },
}));
jest.mock("back-end/src/models/DataSourceModel", () => ({
  getDataSourceById: jest.fn(),
}));
jest.mock("back-end/src/models/MetricModel", () => ({
  getMetricMap: jest.fn(),
}));
jest.mock("back-end/src/models/FactTableModel", () => ({
  getFactTableMap: jest.fn(),
}));

const analysisSettings: ExperimentSnapshotAnalysisSettings = {
  dimensions: [""],
  statsEngine: "frequentist",
  regressionAdjusted: false,
  sequentialTesting: false,
  baselineVariationIndex: 0,
  differenceType: "relative",
  pValueCorrection: null,
  numGoalMetrics: 1,
  numGuardrailMetrics: 0,
  postStratificationEnabled: false,
};

function snapshotSettings(
  overrides: Partial<ExperimentSnapshotSettings>,
): ExperimentSnapshotSettings {
  return {
    datasourceId: "ds_1",
    startDate: new Date("2024-01-01T00:00:00Z"),
    endDate: new Date("2024-01-08T00:00:00Z"),
    coverage: 1,
    variations: [
      { id: "0", weight: 0.5 },
      { id: "1", weight: 0.5 },
    ],
    ...overrides,
  } as ExperimentSnapshotSettings;
}

function notebookPayload(script: string): {
  data: { analyses: Record<string, unknown>[] };
} {
  const match = script.match(/json\.loads\("""([\s\S]*?)""", strict=False\)/);
  if (!match) throw new Error("notebook script has no data payload");
  return JSON.parse(match[1]);
}

describe("generateNotebook", () => {
  const context = {
    models: { metricGroups: { getAll: async () => [] } },
  } as unknown as ReqContext;

  beforeEach(() => {
    jest.mocked(getDataSourceById).mockResolvedValue({
      settings: { notebookRunQuery: "print(1)" },
    } as Awaited<ReturnType<typeof getDataSourceById>>);
    jest.mocked(getMetricMap).mockResolvedValue(new Map());
    jest.mocked(getFactTableMap).mockResolvedValue(new Map());
  });

  it("sends switchback burn-in, burn-out, and period length to the notebook", async () => {
    let script = "";
    jest.mocked(PythonShell.runString).mockImplementation(((
      source: string,
      _options: unknown,
      callback: (err: null, result: string[]) => void,
    ) => {
      script = source;
      callback(null, ["# notebook"]);
    }) as typeof PythonShell.runString);

    await generateNotebook({
      context,
      queryPointers: [],
      snapshotSettings: snapshotSettings({
        switchbackSettings: {
          periodHours: 24,
          burnInHours: 1,
          burnOutHours: 2,
          randomizationUnit: "user",
          periodAnchorDate: new Date("2024-01-01T00:00:00Z"),
        },
      }),
      analysisSettings,
      variationNames: ["Control", "Treatment"],
      url: "/experiment/exp_1",
      name: "Switchback",
      description: "",
    });

    const analysis = notebookPayload(script).data.analyses[0];
    expect(analysis.is_switchback).toBe(true);
    expect(analysis.switchback_burn_in_prop).toBeCloseTo(1 / 24);
    expect(analysis.switchback_burn_out_prop).toBeCloseTo(2 / 24);
    expect(analysis.switchback_period_length_days).toBe(1);
    expect(analysis.post_stratification_enabled).toBe(true);
  });
});
