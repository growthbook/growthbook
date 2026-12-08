import type { FeatureInterface } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import { ACTIVE_DRAFT_STATUSES } from "shared/validators";
import type { ExperimentInterface } from "shared/types/experiment";
import type { ReqContext } from "back-end/types/request";
import type { ApiReqContext } from "back-end/types/api";
import { getFeaturesWithPrerequisitesOn } from "back-end/src/models/FeatureModel";
import { getAllExperimentsForStaleGraph } from "back-end/src/models/ExperimentModel";
import { getRevisionsByStatus } from "back-end/src/models/FeatureRevisionModel";
import { getContextForAgendaJobByOrgObject } from "./organizations";

/**
 * The part of the feature graph a stale verdict for `featureIds` reads: those
 * features, every feature that depends on them (transitively), the
 * experiments their experiment-ref rules point at, and the experiments that
 * depend on any of them, one query per dependency level.
 *
 * Loaded with full read access: whether a flag still has live dependents does
 * not depend on who is asking.
 */
export async function loadStaleGraph(
  context: ReqContext | ApiReqContext,
  featureIds: string[],
): Promise<{
  features: FeatureInterface[];
  experiments: ExperimentInterface[];
}> {
  const scan = getContextForAgendaJobByOrgObject(context.org);
  const features = new Map<string, FeatureInterface>();
  let frontier = [...new Set(featureIds)];
  // Each query scans the organization's features, so a flag's dependents are
  // looked up once: the requested flags come back from the first query but
  // aren't searched again
  const searched = new Set(frontier);
  while (frontier.length) {
    const loaded = await getFeaturesWithPrerequisitesOn(scan, frontier);
    frontier = [];
    for (const feature of loaded) {
      if (features.has(feature.id)) continue;
      features.set(feature.id, feature);
      if (searched.has(feature.id)) continue;
      searched.add(feature.id);
      frontier.push(feature.id);
    }
  }

  const graphIds = [...features.keys()];
  const referencedExperimentIds = [
    ...new Set(
      [...features.values()].flatMap((feature) =>
        (feature.rules ?? []).flatMap((rule) =>
          rule?.type === "experiment-ref" ? [rule.experimentId] : [],
        ),
      ),
    ),
  ];
  const [dependentExperiments, referencedExperiments] = await Promise.all([
    getAllExperimentsForStaleGraph(scan, { prerequisiteIds: graphIds }),
    getAllExperimentsForStaleGraph(scan, { ids: referencedExperimentIds }),
  ]);
  const experiments = new Map(
    [...dependentExperiments, ...referencedExperiments].map((e) => [e.id, e]),
  );
  return {
    features: [...features.values()],
    experiments: [...experiments.values()],
  };
}

/**
 * Each flag's most recent active draft date, for every flag in `featureIds`.
 * `drafts` holds the drafts already loaded for `loadedIds` (null: every flag);
 * drafts for the rest load here.
 */
export async function getDraftDates(
  context: ReqContext | ApiReqContext,
  featureIds: string[],
  drafts: Pick<FeatureRevisionInterface, "featureId" | "dateUpdated">[],
  loadedIds: string[] | null,
): Promise<Map<string, Date>> {
  const loaded = new Set(loadedIds ?? []);
  const missing = loadedIds ? featureIds.filter((id) => !loaded.has(id)) : [];
  const all = missing.length
    ? [
        ...drafts,
        ...(await getRevisionsByStatus(
          context as ReqContext,
          [...ACTIVE_DRAFT_STATUSES],
          { sparse: true, featureIds: missing },
        )),
      ]
    : drafts;
  const dates = new Map<string, Date>();
  for (const draft of all) {
    const date = new Date(draft.dateUpdated ?? 0);
    const existing = dates.get(draft.featureId);
    if (!existing || date > existing) dates.set(draft.featureId, date);
  }
  return dates;
}
