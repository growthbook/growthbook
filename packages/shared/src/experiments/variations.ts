import {
  ExperimentInterface,
  ExperimentPhase,
  Variation,
  VariationStatus,
} from "shared/types/experiment";
import { DestinationURL } from "shared/types/url-redirect";

type ExperimentWithVariations = Pick<ExperimentInterface, "variations">;

type ExperimentWithVariationsAndPhases = ExperimentWithVariations & {
  phases: Pick<ExperimentPhase, "variations">[];
};

type VariationWithIndex = Variation & {
  index: number;
};

type VariationWithIndexAndStatus = Variation & {
  status: VariationStatus;
  index: number;
};

/**
 * Returns the variations for the current/latest phase of an experiment.
 * Today this just returns experiment.variations directly. In the future,
 * this will merge phase-level variation status with top-level metadata.
 */
export function getLatestPhaseVariations(
  experiment: ExperimentWithVariationsAndPhases,
): VariationWithIndexAndStatus[] {
  const latestPhaseIndex = experiment.phases.length - 1;
  return getPhaseVariations(experiment, latestPhaseIndex);
}

/**
 * Names each of a snapshot's results by the variation its saved key belongs
 * to now, as decisions name variations; "" for a key none has. The results
 * keep their order when variations are reordered later.
 */
export function getVariationIdsInSnapshotOrder(
  experiment: ExperimentWithVariationsAndPhases,
  snapshotVariations: { id: string }[],
): string[] {
  const byKey = new Map(
    getLatestPhaseVariations(experiment).map((v, i) => [v.key || i + "", v.id]),
  );
  return snapshotVariations.map((v) => byKey.get(v.id) ?? "");
}

// The latest phase's variations in the shape the experiment stores and writes.
export function getStorableVariations(
  experiment: ExperimentWithVariationsAndPhases,
): Variation[] {
  return getLatestPhaseVariations(experiment).map(
    ({ id, key, name, description, screenshots }) => ({
      id,
      key,
      name,
      description,
      screenshots,
    }),
  );
}

// phase.variations[i] names the variation phase.variationWeights[i] belongs
// to. Positions drift once the experiment's variations are reordered, so a
// phase's weights must be paired by id, not by index.
export function getPhaseWeightsByVariation(
  phase:
    | {
        variations?: { id: string }[];
        variationWeights?: number[];
      }
    | undefined,
  variations: { id: string }[],
): number[] {
  const weights = phase?.variationWeights ?? [];
  const phaseVariations = phase?.variations;
  // Phases saved before per-phase variations existed only have positions.
  if (!phaseVariations?.length)
    return variations.map((_, i) => weights[i] ?? 0);
  const byId = new Map(phaseVariations.map((v, i) => [v.id, weights[i] ?? 0]));
  // A variation the phase never ran took no traffic in it.
  return variations.map((v) => byId.get(v.id) ?? 0);
}

export function getPhaseVariations(
  experiment: ExperimentWithVariationsAndPhases,
  phaseIndex: number,
): VariationWithIndexAndStatus[] {
  const allVariations = getAllVariations(experiment);
  const defaultResponse = allVariations.map((v, i) => ({
    ...v,
    index: i,
    status: "active" as const,
  }));

  const phase = experiment.phases?.[phaseIndex];

  // safe guard in case phase or variations are missing or are an empty array
  if (!phase || !phase.variations || phase.variations.length === 0) {
    return defaultResponse;
  }

  let hasMissing = false;
  const foundVariations: VariationWithIndexAndStatus[] = [];
  for (const v of phase.variations) {
    const foundVariation = allVariations.find((allV) => allV.id === v.id);
    if (foundVariation === undefined) {
      hasMissing = true;
      break;
    }
    foundVariations.push({
      ...foundVariation,
      // Add status from phase variation, if present
      status: v.status,
    });
  }
  // If any missing, fall back to all variations with status "active"
  if (hasMissing) {
    return defaultResponse;
  }

  return foundVariations;
}

/**
 * Returns all variations defined on an experiment, regardless of phase.
 * Use this when you need to look up a variation by index or ID outside
 * the scope of a specific phase (e.g. winner, releasedVariationId).
 * Sometimes we do look up via index within a phase, such as around results
 * computation from the stats engine, and in those cases, please use
 * getLatestPhaseVariations.
 */
export function getAllVariations(
  experiment: ExperimentWithVariations,
): VariationWithIndex[] {
  return experiment.variations.map((v, i) => ({
    ...v,
    index: i,
  }));
}

// The variation each of a snapshot's results belongs to, by the key saved with
// the snapshot; null where no variation has that key now. A variation with no
// key is saved as its position. When no saved key matches a variation, as when
// the snapshot has none, the results pair with `variations` by position.
export function getVariationsInSnapshotOrder<
  V extends { id: string; key: string },
>(variations: V[], snapshotVariations: { id: string }[]): (V | null)[] {
  const byKey = snapshotVariations.map(
    ({ id }) =>
      variations.find((v) => v.key === id) ??
      variations.find((v) => v.id === id) ??
      variations.find((v, i) => !v.key && i + "" === id) ??
      null,
  );
  return byKey.some((v) => v !== null) ? byKey : variations;
}

// One destination per variation, as an experiment's variation sync leaves a redirect.
export function syncedDestinationURLs(
  destinationURLs: DestinationURL[],
  variations: Pick<Variation, "id">[],
): DestinationURL[] {
  const byVariation = new Map(destinationURLs.map((d) => [d.variation, d]));
  return variations.map(
    ({ id }) => byVariation.get(id) ?? { variation: id, url: "" },
  );
}
