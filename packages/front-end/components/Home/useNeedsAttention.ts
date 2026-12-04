import { useMemo, useState } from "react";
import { getHealthSettings } from "shared/enterprise";
import type { FeatureMetaInfo } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { SafeRolloutInterface } from "shared/types/safe-rollout";
import useApi from "@/hooks/useApi";
import { useExperiments } from "@/hooks/useExperiments";
import { useExperimentStatusIndicator } from "@/hooks/useExperimentStatusIndicator";
import { useFeatureMetaInfo } from "@/hooks/useFeatureMetaInfo";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import type { Loadable } from "./HomeCard";
import {
  buildNeedsAttention,
  type NeedsAttentionItem,
} from "./needsAttentionItems";

export function useNeedsAttention(): Loadable<NeedsAttentionItem[]> {
  const { project } = useDefinitions();
  const { userId, settings, hasCommercialFeature } = useUser();
  const hasDecisionFramework = hasCommercialFeature("decision-framework");
  const indicatorFor = useExperimentStatusIndicator();
  const [now] = useState(() => Date.now());

  const experiments = useExperiments("", true);
  const featureMeta = useFeatureMetaInfo();
  const revisions = useApi<{
    revisions: (FeatureRevisionInterface & { featureMeta?: FeatureMetaInfo })[];
  }>("/revision/feature?sparse=true");
  const safeRollouts = useApi<{ safeRollouts: SafeRolloutInterface[] }>(
    "/safe-rollout",
  );

  const featureMetaById = useMemo(
    () => new Map(featureMeta.features.map((f) => [f.id, f])),
    [featureMeta.features],
  );
  const items = useMemo(
    () =>
      revisions.data && safeRollouts.data
        ? buildNeedsAttention({
            experiments: experiments.experiments,
            indicatorFor: (e) => indicatorFor(e),
            revisions: revisions.data.revisions,
            safeRollouts: safeRollouts.data.safeRollouts,
            featureMeta: featureMetaById,
            healthSettings: getHealthSettings(settings, hasDecisionFramework),
            userId: userId ?? null,
            project,
            now,
          })
        : null,
    [
      experiments.experiments,
      indicatorFor,
      featureMetaById,
      revisions.data,
      safeRollouts.data,
      settings,
      hasDecisionFramework,
      userId,
      project,
      now,
    ],
  );

  if (
    experiments.error ||
    featureMeta.error ||
    revisions.error ||
    safeRollouts.error
  ) {
    return {
      status: "error",
      retry: () => {
        experiments.mutateExperiments();
        featureMeta.mutate();
        revisions.mutate();
        safeRollouts.mutate();
      },
    };
  }
  if (experiments.loading || featureMeta.loading || !items) {
    return { status: "loading" };
  }

  return { status: "ready", data: items };
}
