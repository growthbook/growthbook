import { useCallback, useMemo, useState } from "react";
import { Box } from "@radix-ui/themes";
import type { FeatureInterface } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import useApi from "@/hooks/useApi";
import { useFeatureExperimentChecklists } from "@/services/features";
import type { ReviewRequestView } from "@/components/Notifications/types";
import {
  DraftFeatureChecklistStatus,
  type ChecklistReadyStatus,
} from "@/components/PreLaunchChecklist/PreLaunchChecklist";
import Collapse from "@/ui/Collapse";
import HelperText from "@/ui/HelperText";
import { splitFeatureRef } from "./utils";

// Nobody is there to finish a checklist when a draft publishes on its own, so
// it publishes without starting that experiment.
export default function UnfinishedChecklistWarning({
  view,
  show,
}: {
  view: ReviewRequestView;
  show: boolean;
}) {
  const { featureId, version } = splitFeatureRef(view.ref);
  const { data } = useApi<{
    feature: FeatureInterface | null;
    revisions: FeatureRevisionInterface[];
    experiments?: ExperimentInterfaceStringDates[];
  }>(`/feature/${encodeURIComponent(featureId)}?v=${version}`);
  const draft = data?.revisions.find((r) => r.version === version);
  if (!data?.feature || !draft?.experimentActions?.length) return null;
  return (
    <Warning
      feature={data.feature}
      draft={draft}
      experiments={data.experiments}
      show={show}
    />
  );
}

function Warning({
  feature,
  draft,
  experiments,
  show,
}: {
  feature: FeatureInterface;
  draft: FeatureRevisionInterface;
  experiments?: ExperimentInterfaceStringDates[];
  show: boolean;
}) {
  const experimentsMap = useMemo(
    () => new Map((experiments ?? []).map((e) => [e.id, e])),
    [experiments],
  );
  const { experiments: launched } = useFeatureExperimentChecklists({
    feature,
    revision: draft,
    experimentsMap,
  });
  const [statuses, setStatuses] = useState<
    Record<string, ChecklistReadyStatus>
  >({});
  const report = useCallback(
    (id: string, status: ChecklistReadyStatus) =>
      setStatuses((prev) => ({ ...prev, [id]: status })),
    [],
  );

  const starts = launched.flatMap((experiment) => {
    const action = draft.experimentActions?.find(
      (a) => a.mode === "start" && a.experimentId === experiment.id,
    );
    return action ? [{ experiment, action }] : [];
  });
  const unfinished = starts.filter(({ experiment, action }) => {
    const status = statuses[experiment.id];
    if (!status || status.loading) return false;
    return (
      status.hasHardBlockers ||
      (status.hasSoftBlockers && !action.skipChecklist)
    );
  }).length;

  return (
    <>
      {starts.map(({ experiment }) => (
        <DraftFeatureChecklistStatus
          key={experiment.id}
          experiment={experiment}
          feature={feature}
          onReady={(status) => report(experiment.id, status)}
        />
      ))}
      <Collapse open={show && unfinished > 0}>
        <Box pt="2">
          <HelperText status="warning" size="sm">
            {unfinished === 1
              ? "1 experiment won't start unless its checklist is finished first"
              : `${unfinished} experiments won't start unless their checklists are finished first`}
          </HelperText>
        </Box>
      </Collapse>
    </>
  );
}
