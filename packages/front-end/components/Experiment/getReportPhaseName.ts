import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { ReportInterface } from "shared/types/report";

export type PhaseLike = {
  name?: string;
  dateStarted?: string | Date;
  dateEnded?: string | Date | null;
};

export function phaseNameFromDates(
  phases: PhaseLike[] | undefined,
  start?: string | Date,
): string | undefined {
  if (!phases?.length || !start) return undefined;

  const startMs = new Date(start).getTime();
  if (Number.isNaN(startMs)) return undefined;

  const exact = phases.find(
    (phase) =>
      phase.dateStarted && new Date(phase.dateStarted).getTime() === startMs,
  );
  if (exact?.name) return exact.name;

  const containing = phases.find((phase) => {
    if (!phase.dateStarted) return false;
    const phaseStart = new Date(phase.dateStarted).getTime();
    const phaseEnd = phase.dateEnded
      ? new Date(phase.dateEnded).getTime()
      : Infinity;
    return startMs >= phaseStart && startMs <= phaseEnd;
  });
  return containing?.name;
}

export function getReportPhaseName(
  report: ReportInterface,
  experiment: ExperimentInterfaceStringDates,
): string {
  if (report.type === "experiment-snapshot") {
    const phases = report.experimentMetadata?.phases?.length
      ? report.experimentMetadata.phases
      : experiment.phases;
    return (
      phaseNameFromDates(
        phases,
        report.experimentAnalysisSettings?.dateStarted,
      ) || "Unknown"
    );
  }

  return (
    phaseNameFromDates(experiment.phases, report.args?.startDate) || "Unknown"
  );
}
