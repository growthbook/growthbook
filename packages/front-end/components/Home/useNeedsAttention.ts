import { useMemo, useState } from "react";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { SafeRolloutInterface } from "shared/types/safe-rollout";
import useApi from "@/hooks/useApi";
import { useExperiments } from "@/hooks/useExperiments";
import {
  useExperimentStatusIndicator,
  useHealthSettings,
} from "@/hooks/useExperimentStatusIndicator";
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
  const { userId } = useUser();
  const indicatorFor = useExperimentStatusIndicator();
  const healthSettings = useHealthSettings();
  const [now, setNow] = useState(() => Date.now());

  // All Projects: the Project filter runs once, in buildNeedsAttention, which
  // also drops archived ones. Archived are included to share Jump Back In's key.
  const experiments = useExperiments("", true);
  const featureMeta = useFeatureMetaInfo();
  const revisions = useApi<{ revisions: FeatureRevisionInterface[] }>(
    "/revision/feature?sparse=true",
  );
  // Re-read the clock on every refresh, so a Safe Rollout that has since
  // passed its planned duration shows up without a reload.
  const safeRollouts = useApi<{ safeRollouts: SafeRolloutInterface[] }>(
    "/safe-rollout",
    { onSuccess: () => setNow(Date.now()) },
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
            indicatorFor,
            revisions: revisions.data.revisions,
            safeRollouts: safeRollouts.data.safeRollouts,
            featureMeta: featureMetaById,
            healthSettings,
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
      healthSettings,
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
