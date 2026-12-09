import React, { useState } from "react";
import type { SnapshotPriorSelection } from "shared/validators";
import type { DifferenceType } from "shared/types/stats";
import type { SnapshotMetric } from "shared/types/experiment-snapshot";
import type {
  ExperimentReportVariation,
  MetricSnapshotSettings,
} from "shared/types/report";
import Collapse, { CollapseTrigger } from "@/ui/Collapse";
import Text from "@/ui/Text";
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
  previouslyUnadjusted:
    "This phase was analyzed before a fitted prior was configured",
  population: "The experiment population is outside the fitted population",
  experimentOverride: "The experiment specifies its own prior",
};

function ComponentTable({
  caption,
  components,
}: {
  caption: string;
  components: NonNullable<SnapshotMetric["posteriorComponents"]>;
}) {
  return (
    <Table size="sm" variant="ghost">
      <caption>{caption}</caption>
      <TableHeader>
        <TableRow>
          <TableColumnHeader scope="col">Weight</TableColumnHeader>
          <TableColumnHeader scope="col">Mean</TableColumnHeader>
          <TableColumnHeader scope="col">Standard deviation</TableColumnHeader>
        </TableRow>
      </TableHeader>
      <TableBody>
        {components.map((c, index) => (
          <TableRow key={index}>
            {[c.weight, c.mean, c.stddev].map((value, j) => (
              <TableCell key={j}>{Number(value.toPrecision(5))}</TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

type PriorSettings = Pick<
  MetricSnapshotSettings,
  "properPrior" | "properPriorMean" | "properPriorStdDev"
>;

function fallbackPriorLabel(result: SnapshotMetric, settings?: PriorSettings) {
  const reason = result.realizedSettings?.customPriorSkipped;
  if (
    !reason ||
    result.uplift?.dist !== "normal" ||
    result.errorMessage ||
    result.computeFailed
  )
    return;
  if (reason === "covariateAsResponse") return "Used a flat prior";
  if (!settings) return;
  return settings.properPrior
    ? `Used a Gaussian prior on relative lift (mean ${settings.properPriorMean}, standard deviation ${settings.properPriorStdDev})`
    : "Used a flat prior";
}

export function MetricDrilldownPrior({
  fittedPrior,
  differenceType,
  priorSettings,
  variations,
  results,
}: {
  differenceType: DifferenceType;
  fittedPrior?: Extract<SnapshotPriorSelection, { prior: unknown }>;
  priorSettings?: PriorSettings;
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
        {fittedPrior && (
          <ComponentTable
            caption={`Fitted prior ${fittedPrior.prior.version}${fittedPrior.label ? ` (${fittedPrior.label})` : ""}, relative lift`}
            components={fittedPrior.prior.components}
          />
        )}
        {variations.map(({ index, name }) => {
          const result = results[index];
          const { customPriorVersion, customPriorSkipped } =
            result?.realizedSettings ?? {};
          if (!customPriorVersion && !customPriorSkipped) return null;
          const fallbackPrior = fallbackPriorLabel(result, priorSettings);
          return (
            <div key={index} role="group" aria-label={name}>
              <VariationLabel number={index} name={name} />
              {customPriorSkipped
                ? (skipped[customPriorSkipped] ?? "Fitted prior skipped")
                : `Applied version ${customPriorVersion}`}
              {fallbackPrior && (
                <Text as="div" size="sm">
                  {fallbackPrior}
                </Text>
              )}
              {!!result.posteriorComponents?.length && (
                <ComponentTable
                  caption={`Posterior components, ${differenceType} lift`}
                  components={result.posteriorComponents}
                />
              )}
            </div>
          );
        })}
      </Collapse>
    </>
  );
}
