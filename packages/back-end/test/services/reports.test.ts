import { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import { ReportInterface } from "shared/types/report";
import {
  copySnapshotForReport,
  getMetricForSnapshot,
} from "back-end/src/services/reports";
import {
  isReportSharedForEditing,
  isReportSharedWithUser,
} from "back-end/src/models/ReportModel";
import { factMetricFactory } from "back-end/test/factories/FactMetric.factory";

describe("copySnapshotForReport", () => {
  const snapshot = {
    id: "snp_original",
    experiment: "exp_1",
    type: "standard",
    triggeredBy: "schedule",
    report: "rep_original",
    dimension: "country",
    health: { traffic: { overall: { variationUnits: [10, 12] } } },
  } as unknown as ExperimentSnapshotInterface;

  it("returns a manual report snapshot with a new id and the same results", () => {
    const copy = copySnapshotForReport(snapshot);

    expect(copy.id).toMatch(/^snp_/);
    expect(copy.id).not.toBe("snp_original");
    expect(copy).toMatchObject({
      experiment: "exp_1",
      type: "report",
      triggeredBy: "manual",
      dimension: "country",
    });
  });

  it("fills in a missing traffic dimension map without touching the original", () => {
    const copy = copySnapshotForReport(snapshot);

    expect(copy.health?.traffic.dimension).toEqual({});
    expect(snapshot.health?.traffic.dimension).toBeUndefined();
    expect(snapshot.id).toBe("snp_original");
  });

  it("takes a new-metrics update's dates from the results it copies", () => {
    const base = {
      dateCreated: new Date("2026-11-01T00:00:00Z"),
      runStarted: new Date("2026-11-01T00:05:00Z"),
    };
    const update = {
      ...snapshot,
      dateCreated: new Date("2026-11-20T00:00:00Z"),
      runStarted: new Date("2026-11-20T00:05:00Z"),
      updateScope: { kind: "new_metrics", base },
    } as unknown as ExperimentSnapshotInterface;

    const copy = copySnapshotForReport(update);

    expect(copy.dateCreated).toEqual(base.dateCreated);
    expect(copy.runStarted).toEqual(base.runStarted);
    expect(copy.updateScope).toBeUndefined();
    expect(update.updateScope).toBeDefined();
  });
});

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
