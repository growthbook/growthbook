import React from "react";
import type { SnapshotMetric } from "shared/types/experiment-snapshot";
import type { DifferenceType } from "shared/types/stats";
import type { ExperimentReportVariation } from "shared/types/report";
import VariationLabel from "@/ui/VariationLabel";

const skipped: Record<string, string> = {
  minUsersPerVariation: "A variation has too few users",
  maxStandardError: "The relative standard error exceeds the fitted limit",
  zeroControlMean: "The control mean is zero",
  effectMoments: "The effect or its uncertainty could not be estimated",
  dimension: "Dimension breakdown",
  differenceType: "Scaled impact",
  covariateAsResponse: "Pre-exposure analysis",
  statsEngine: "Frequentist analysis",
  noVersion: "No version was in effect at phase start",
  withdrawn: "The prior was withdrawn",
  population: "The experiment population is outside the fitted population",
  experimentOverride: "The experiment specifies its own prior",
};

export function MetricDrilldownPrior({
  differenceType,
  variations,
  results,
}: {
  differenceType: DifferenceType;
  variations: Pick<ExperimentReportVariation, "index" | "name">[];
  results: SnapshotMetric[];
}) {
  return (
    <details>
      <summary>Fitted prior details</summary>
      {variations.map(({ index, name }) => {
        const result = results[index];
        const { customPriorVersion, customPriorSkipped } =
          result?.realizedSettings ?? {};
        if (!customPriorVersion && !customPriorSkipped) return null;
        return (
          <div key={index} role="group" aria-label={name}>
            <VariationLabel number={index} name={name} />
            {customPriorSkipped
              ? (skipped[customPriorSkipped] ?? "Fitted prior skipped")
              : `Applied version ${customPriorVersion}`}
            {!!result.posteriorComponents?.length && (
              <table>
                <caption>Posterior components, {differenceType} lift</caption>
                <thead>
                  <tr>
                    <th scope="col">Weight</th>
                    <th scope="col">Mean</th>
                    <th scope="col">Standard deviation</th>
                  </tr>
                </thead>
                <tbody>
                  {result.posteriorComponents.map((c, index) => (
                    <tr key={index}>
                      {[c.weight, c.mean, c.stddev].map((value, j) => (
                        <td key={j}>{Number(value.toPrecision(5))}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        );
      })}
    </details>
  );
}
