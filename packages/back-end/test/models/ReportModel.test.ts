import {
  ExperimentReportAnalysisSettings,
  ExperimentSnapshotReportInterface,
} from "shared/types/report";
import {
  createReport,
  updateReport,
  getReportByUid,
} from "back-end/src/models/ReportModel";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

const analysisSettings = (
  overrides: Partial<ExperimentReportAnalysisSettings>,
): ExperimentReportAnalysisSettings =>
  ({
    dimensions: [],
    ...overrides,
  }) as ExperimentReportAnalysisSettings;

const baseReport = (
  overrides: Partial<ExperimentSnapshotReportInterface>,
): Partial<ExperimentSnapshotReportInterface> => ({
  type: "experiment-snapshot",
  experimentId: "exp_1",
  title: "Report",
  ...overrides,
});

describe("ReportModel switchback CUPED normalization", () => {
  const organization = "org_report_switchback";

  beforeAll(connectTestMongo);
  afterAll(disconnectTestMongo);

  it("forces CUPED off when creating a switchback report", async () => {
    const report = await createReport(
      organization,
      baseReport({
        experimentAnalysisSettings: analysisSettings({
          isSwitchback: true,
          regressionAdjustmentEnabled: true,
        }),
      }),
    );

    expect(report.experimentAnalysisSettings.regressionAdjustmentEnabled).toBe(
      false,
    );
  });

  it("rejects an activation metric on a switchback report", async () => {
    await expect(
      createReport(
        organization,
        baseReport({
          experimentAnalysisSettings: analysisSettings({
            isSwitchback: true,
            activationMetric: "met_activation",
          }),
        }),
      ),
    ).rejects.toThrow(/Activation metrics aren't supported for switchback/);
  });

  it("leaves CUPED alone when creating a non-switchback report", async () => {
    const report = await createReport(
      organization,
      baseReport({
        experimentAnalysisSettings: analysisSettings({
          isSwitchback: false,
          regressionAdjustmentEnabled: true,
        }),
      }),
    );

    expect(report.experimentAnalysisSettings.regressionAdjustmentEnabled).toBe(
      true,
    );
  });

  it("forces CUPED off when an update turns it on for a switchback report", async () => {
    const report = await createReport(
      organization,
      baseReport({
        experimentAnalysisSettings: analysisSettings({ isSwitchback: true }),
      }),
    );

    await updateReport(organization, report.id, {
      experimentAnalysisSettings: analysisSettings({
        isSwitchback: true,
        regressionAdjustmentEnabled: true,
      }),
    });

    const updated = (await getReportByUid(
      report.uid,
    )) as ExperimentSnapshotReportInterface | null;
    expect(
      updated?.experimentAnalysisSettings?.regressionAdjustmentEnabled,
    ).toBe(false);
  });

  it("rejects adding an activation metric to a switchback report", async () => {
    const report = await createReport(
      organization,
      baseReport({
        experimentAnalysisSettings: analysisSettings({ isSwitchback: true }),
      }),
    );

    await expect(
      updateReport(organization, report.id, {
        experimentAnalysisSettings: analysisSettings({
          isSwitchback: true,
          activationMetric: "met_activation",
        }),
      }),
    ).rejects.toThrow(/Activation metrics aren't supported for switchback/);
  });
});
