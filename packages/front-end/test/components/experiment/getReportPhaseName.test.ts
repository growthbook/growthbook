import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import type { ReportInterface } from "shared/types/report";
import {
  getReportPhaseName,
  phaseNameFromDates,
} from "@/components/Experiment/getReportPhaseName";

const phases = [
  {
    name: "Phase 1",
    dateStarted: "2026-01-01T00:00:00.000Z",
    dateEnded: "2026-02-01T00:00:00.000Z",
  },
  {
    name: "Phase 2",
    dateStarted: "2026-02-01T00:00:00.000Z",
  },
];

const experiment = {
  phases,
} as ExperimentInterfaceStringDates;

function snapshotReport(
  overrides: Partial<{
    dateStarted: Date;
    metadataPhases: typeof phases;
  }> = {},
): ReportInterface {
  const dateStarted =
    overrides.dateStarted ?? new Date("2026-01-15T00:00:00.000Z");
  return {
    type: "experiment-snapshot",
    experimentMetadata: {
      type: "standard",
      phases: overrides.metadataPhases ?? phases,
      variations: [],
    },
    experimentAnalysisSettings: {
      dateStarted,
    },
  } as ReportInterface;
}

function legacyReport(startDate: Date): ReportInterface {
  return {
    type: "experiment",
    args: { startDate },
  } as ReportInterface;
}

describe("phaseNameFromDates", () => {
  it("returns the phase whose start date matches exactly", () => {
    expect(phaseNameFromDates(phases, "2026-02-01T00:00:00.000Z")).toBe(
      "Phase 2",
    );
  });

  it("returns the phase that contains the start date", () => {
    expect(phaseNameFromDates(phases, "2026-01-15T12:00:00.000Z")).toBe(
      "Phase 1",
    );
  });

  it("returns undefined when the date is before every phase", () => {
    expect(
      phaseNameFromDates(phases, "2025-12-01T00:00:00.000Z"),
    ).toBeUndefined();
  });

  it("returns undefined when there is no start date", () => {
    expect(phaseNameFromDates(phases)).toBeUndefined();
  });

  it("returns undefined for an empty phase list", () => {
    expect(phaseNameFromDates([], "2026-01-15T00:00:00.000Z")).toBeUndefined();
  });
});

describe("getReportPhaseName", () => {
  it("uses snapshot report metadata phases", () => {
    expect(getReportPhaseName(snapshotReport(), experiment)).toBe("Phase 1");
  });

  it("falls back to the experiment phases when snapshot metadata has none", () => {
    const report = snapshotReport({
      metadataPhases: [],
      dateStarted: new Date("2026-02-15T00:00:00.000Z"),
    });
    expect(getReportPhaseName(report, experiment)).toBe("Phase 2");
  });

  it("uses the legacy report start date", () => {
    expect(
      getReportPhaseName(
        legacyReport(new Date("2026-01-20T00:00:00.000Z")),
        experiment,
      ),
    ).toBe("Phase 1");
  });

  it("returns Unknown when no phase matches", () => {
    expect(
      getReportPhaseName(
        snapshotReport({ dateStarted: new Date("2025-06-01T00:00:00.000Z") }),
        experiment,
      ),
    ).toBe("Unknown");
  });
});
