import React, { useState } from "react";
import type { SnapshotMetric } from "shared/types/experiment-snapshot";
import type { DifferenceType } from "shared/types/stats";
import type { ExperimentReportVariation } from "shared/types/report";
import Collapse, { CollapseTrigger } from "@/ui/Collapse";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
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
  const [open, setOpen] = useState(false);
  return (
    <>
      <CollapseTrigger open={open} onOpenChange={setOpen}>
        Fitted prior details
      </CollapseTrigger>
      <Collapse open={open}>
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
                <Table size="sm" variant="ghost">
                  <caption>Posterior components, {differenceType} lift</caption>
                  <TableHeader>
                    <TableRow>
                      <TableColumnHeader scope="col">Weight</TableColumnHeader>
                      <TableColumnHeader scope="col">Mean</TableColumnHeader>
                      <TableColumnHeader scope="col">
                        Standard deviation
                      </TableColumnHeader>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {result.posteriorComponents.map((c, index) => (
                      <TableRow key={index}>
                        {[c.weight, c.mean, c.stddev].map((value, j) => (
                          <TableCell key={j}>
                            {Number(value.toPrecision(5))}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          );
        })}
      </Collapse>
    </>
  );
}
