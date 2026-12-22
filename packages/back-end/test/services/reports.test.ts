import { ReportInterface } from "shared/types/report";
import {
  getMetricForSnapshot,
  reportBaseSnapshotType,
} from "back-end/src/services/reports";
import {
  isReportSharedForEditing,
  isReportSharedWithUser,
} from "back-end/src/models/ReportModel";
import { factMetricFactory } from "back-end/test/factories/FactMetric.factory";

const metric = factMetricFactory.build({
  id: "fact_window",
  windowSettings: {
    type: "conversion",
    delayValue: 2,
    delayUnit: "days",
    windowValue: 3,
    windowUnit: "days",
  },
});

function windowSettingsWith(
  override: Parameters<typeof getMetricForSnapshot>[0]["metricOverrides"],
) {
  return getMetricForSnapshot({
    id: metric.id,
    metricMap: new Map([[metric.id, metric]]),
    metricOverrides: override,
    decisionFrameworkSettings: {},
  })?.computedSettings.windowSettings;
}

describe("getMetricForSnapshot window overrides", () => {
  it("keeps the metric's window and unit when only the window type is overridden", () => {
    expect(
      windowSettingsWith([{ id: metric.id, windowType: "conversion" }]),
    ).toMatchObject({ type: "conversion", windowValue: 3, windowUnit: "days" });
  });

  it("keeps the metric's window and unit when only the delay is overridden", () => {
    expect(
      windowSettingsWith([
        { id: metric.id, windowType: "conversion", delayHours: 1 },
      ]),
    ).toMatchObject({
      delayValue: 1,
      delayUnit: "hours",
      windowValue: 3,
      windowUnit: "days",
    });
  });

  it("uses hours for an overridden delay of zero", () => {
    expect(
      windowSettingsWith([
        { id: metric.id, windowType: "conversion", delayHours: 0 },
      ]),
    ).toMatchObject({ delayValue: 0, delayUnit: "hours" });
  });

  it("uses hours for an overridden window length", () => {
    expect(
      windowSettingsWith([
        { id: metric.id, windowType: "conversion", windowHours: 12 },
      ]),
    ).toMatchObject({ windowValue: 12, windowUnit: "hours" });
  });

  it("switches to the overridden window type with the metric's window", () => {
    expect(
      windowSettingsWith([{ id: metric.id, windowType: "lookback" }]),
    ).toMatchObject({ type: "lookback", windowValue: 3, windowUnit: "days" });
  });
});

describe("isReportSharedWithUser", () => {
  const report = (fields: Record<string, unknown>) =>
    ({ userId: "u_owner", ...fields }) as ReportInterface;

  it("always shows a report to its owner, and ownerless reports to anyone", () => {
    const priv = { type: "experiment-snapshot", shareLevel: "private" };
    expect(isReportSharedWithUser(report(priv), "u_owner")).toBe(true);
    expect(
      isReportSharedWithUser(report({ ...priv, userId: undefined }), "u_other"),
    ).toBe(true);
  });

  it("hides private reports from other users and from callers with no user", () => {
    for (const fields of [
      { type: "experiment-snapshot", shareLevel: "private" },
      { type: "experiment", status: "private" },
    ]) {
      expect(isReportSharedWithUser(report(fields), "u_other")).toBe(false);
      expect(isReportSharedWithUser(report(fields), "")).toBe(false);
      expect(isReportSharedWithUser(report(fields), undefined)).toBe(false);
    }
  });

  it("shows shared reports, including ones saved before share controls existed", () => {
    for (const fields of [
      { type: "experiment-snapshot", shareLevel: "organization" },
      { type: "experiment-snapshot", shareLevel: "public" },
      { type: "experiment-snapshot" },
      // Snapshot reports are created with status "private"; only shareLevel counts.
      { type: "experiment-snapshot", status: "private" },
      { type: "experiment", status: "published" },
      { type: "experiment" },
    ]) {
      expect(isReportSharedWithUser(report(fields), "u_other")).toBe(true);
    }
  });
});

describe("isReportSharedForEditing", () => {
  const report = (fields: Record<string, unknown>) =>
    ({ userId: "u_owner", ...fields }) as ReportInterface;

  it("shares organization-editable, ownerless and legacy reports", () => {
    for (const fields of [
      { type: "experiment-snapshot", editLevel: "organization" },
      { type: "experiment-snapshot" },
      { type: "experiment-snapshot", editLevel: "private", userId: undefined },
      { type: "experiment" },
    ]) {
      expect(isReportSharedForEditing(report(fields))).toBe(true);
    }
  });

  it("keeps privately editable reports to their owner", () => {
    expect(
      isReportSharedForEditing(
        report({ type: "experiment-snapshot", editLevel: "private" }),
      ),
    ).toBe(false);
  });
});

describe("reportBaseSnapshotType", () => {
  // getSnapshotType stores an analysis of any non-latest phase as
  // "exploratory", so a "standard" filter finds nothing for those phases.
  it("filters to standard only for the latest phase", () => {
    expect(reportBaseSnapshotType(2, 3)).toBe("standard");
    expect(reportBaseSnapshotType(0, 1)).toBe("standard");
  });

  it("accepts exploratory snapshots for an older phase", () => {
    expect(reportBaseSnapshotType(0, 3)).toBeUndefined();
    expect(reportBaseSnapshotType(1, 3)).toBeUndefined();
  });

  // The same phase must resolve the same way whether the caller named it or
  // fell through to the default.
  it("does not depend on how the phase was chosen", () => {
    const latest = 4;
    expect(reportBaseSnapshotType(latest, 5)).toBe(
      reportBaseSnapshotType(5 - 1, 5),
    );
  });
});
