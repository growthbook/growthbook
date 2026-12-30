import { useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { interleavingEndpoints } from "shared/api-endpoints";
import type { ApiInterleavingInterface } from "shared/validators";
import { interleavingInSDKPayload } from "shared/util";
import {
  canRunInterleavingControl,
  interleavingEnvsForChange,
} from "shared/permissions";
import { useRestApiCall } from "@/services/restApi";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useEnvironments } from "@/services/features";
import { interleavingStatusIndicatorData } from "@/services/interleaving";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import ExperimentStatusIndicator from "@/components/Experiment/TabbedPage/ExperimentStatusIndicator";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import ConfirmDialog from "@/ui/ConfirmDialog";
import Metadata from "@/ui/Metadata";
import Text from "@/ui/Text";
import { TabsContent, TabsTrigger } from "@/ui/Tabs";
import {
  DetailsPageTabs,
  DetailsPageTitleBar,
} from "@/components/Layout/DetailsPageHeader";
import SortedTags from "@/components/Tags/SortedTags";
import Owner from "@/components/Avatar/Owner";
import InterleavingForm from "@/enterprise/components/Interleaving/InterleavingForm";
import InterleavingOverview from "./InterleavingOverview";
import InterleavingResults from "./InterleavingResults";
import InterleavingMoreMenu from "./InterleavingMoreMenu";
import EditInterleavingInfoModal from "./EditInterleavingInfoModal";
import EditInterleavingStatusModal from "./EditInterleavingStatusModal";
import EditInterleavingRankersModal from "./EditInterleavingRankersModal";
import EditInterleavingTargetingModal from "./EditInterleavingTargetingModal";
import EditInterleavingAnalysisModal from "./EditInterleavingAnalysisModal";
import EditInterleavingEnvironmentsModal from "./EditInterleavingEnvironmentsModal";
import CompareInterleavingEventsModal from "./CompareInterleavingEventsModal";
import StopInterleavingWarning from "./StopInterleavingWarning";
import EditInterleavingDescriptionModal from "./EditInterleavingDescriptionModal";

export default function InterleavingDetailPage({
  interleaving: il,
  mutate,
}: {
  interleaving: ApiInterleavingInterface;
  mutate: () => Promise<unknown>;
}) {
  const restApiCall = useRestApiCall();
  const permissionsUtil = usePermissionsUtil();
  const environments = useEnvironments();
  const { getDatasourceById, getProjectById } = useDefinitions();
  const [confirmStop, setConfirmStop] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const showResults = il.status !== "draft";

  const [infoModal, setInfoModal] = useState(false);
  const [statusModal, setStatusModal] = useState(false);
  const [rankersModal, setRankersModal] = useState(false);
  const [targetingModal, setTargetingModal] = useState(false);
  const [analysisModal, setAnalysisModal] = useState(false);
  const [environmentsModal, setEnvironmentsModal] = useState(false);
  const [auditModal, setAuditModal] = useState(false);
  const [duplicateModal, setDuplicateModal] = useState(false);
  const [descriptionModal, setDescriptionModal] = useState(false);

  const changeEnvs = interleavingEnvsForChange({
    existing: il,
    environmentIds: environments.map((e) => e.id),
  });
  const canRun = canRunInterleavingControl(permissionsUtil, il, changeEnvs);
  const canEdit =
    permissionsUtil.canUpdateInterleaving({ project: il.project }, {}) &&
    !il.archived;
  // The server also demands run permission once a change reaches the SDK
  // payload, so payload-affecting edits must not be offered without it.
  const isInSDKPayload = interleavingInSDKPayload(il);
  const canEditServing = canEdit && (!isInSDKPayload || canRun);

  const start = async () => {
    await restApiCall(interleavingEndpoints.startInterleaving, {
      params: { id: il.id },
    });
    await mutate();
  };
  const stop = async () => {
    await restApiCall(interleavingEndpoints.stopInterleaving, {
      params: { id: il.id },
    });
    await mutate();
  };

  const showStart = canRun && !il.archived && il.status === "draft";
  const showStop = canRun && il.status === "running";

  return (
    <>
      <DetailsPageTitleBar
        title={il.name}
        badges={
          <Box as="span" style={{ userSelect: "none" }}>
            <ExperimentStatusIndicator
              experimentData={interleavingStatusIndicatorData(il)}
            />
          </Box>
        }
        actions={
          showStart ? (
            <Button onClick={start} setError={setError}>
              Start
            </Button>
          ) : showStop ? (
            <Button
              variant="outline"
              color="red"
              onClick={() => setConfirmStop(true)}
            >
              Stop
            </Button>
          ) : null
        }
        menu={
          <InterleavingMoreMenu
            interleaving={il}
            mutate={mutate}
            onEditInfo={() => setInfoModal(true)}
            onEditStatus={() => setStatusModal(true)}
            onDuplicate={() => setDuplicateModal(true)}
            onAuditLog={() => setAuditModal(true)}
          />
        }
      >
        {error && (
          <Callout status="error" mt="3">
            {error}
          </Callout>
        )}
        <Flex align="baseline" gapX="5" gapY="2" wrap="wrap" mt="3">
          <Metadata
            label="Project"
            style={{ alignItems: "baseline" }}
            value={
              <Text weight="regular" color="text-mid" overflowWrap="anywhere">
                {il.project
                  ? (getProjectById(il.project)?.name ?? il.project)
                  : "None"}
              </Text>
            }
          />
          <Metadata label="Owner" value={<Owner ownerId={il.owner} />} />
          <Metadata
            label="Data Source"
            value={
              getDatasourceById(il.datasourceId)?.name ||
              il.datasourceId ||
              "None"
            }
          />
          {il.tags.length > 0 && (
            <Metadata
              label="Tags"
              value={<SortedTags tags={il.tags} useFlex />}
            />
          )}
        </Flex>
      </DetailsPageTitleBar>

      <DetailsPageTabs
        defaultValue={il.status === "running" ? "results" : "overview"}
        persistInURL
        triggers={
          <>
            <TabsTrigger value="overview">Overview</TabsTrigger>
            {showResults && <TabsTrigger value="results">Results</TabsTrigger>}
          </>
        }
      >
        <TabsContent value="overview">
          <Box pt="4">
            <InterleavingOverview
              interleaving={il}
              canEdit={canEdit}
              editDescription={
                canEdit ? () => setDescriptionModal(true) : undefined
              }
              editEnvironments={
                canEditServing ? () => setEnvironmentsModal(true) : undefined
              }
              editRankers={
                canEditServing ? () => setRankersModal(true) : undefined
              }
              editTargeting={
                canEditServing ? () => setTargetingModal(true) : undefined
              }
              editAnalysis={canEdit ? () => setAnalysisModal(true) : undefined}
            />
          </Box>
        </TabsContent>
        {showResults && (
          <TabsContent value="results">
            <Box pt="4">
              <InterleavingResults
                interleaving={il}
                editAnalysis={
                  canEdit ? () => setAnalysisModal(true) : undefined
                }
              />
            </Box>
          </TabsContent>
        )}
      </DetailsPageTabs>

      {infoModal && (
        <EditInterleavingInfoModal
          interleaving={il}
          canEditServing={canEditServing}
          mutate={mutate}
          close={() => setInfoModal(false)}
        />
      )}
      {statusModal && (
        <EditInterleavingStatusModal
          interleaving={il}
          mutate={mutate}
          close={() => setStatusModal(false)}
        />
      )}
      {rankersModal && (
        <EditInterleavingRankersModal
          interleaving={il}
          mutate={mutate}
          close={() => setRankersModal(false)}
        />
      )}
      {targetingModal && (
        <EditInterleavingTargetingModal
          interleaving={il}
          mutate={mutate}
          close={() => setTargetingModal(false)}
        />
      )}
      {analysisModal && (
        <EditInterleavingAnalysisModal
          interleaving={il}
          canEditServing={canEditServing}
          isInSDKPayload={isInSDKPayload}
          mutate={mutate}
          close={() => setAnalysisModal(false)}
        />
      )}
      {environmentsModal && (
        <EditInterleavingEnvironmentsModal
          interleaving={il}
          mutate={mutate}
          close={() => setEnvironmentsModal(false)}
        />
      )}
      {descriptionModal && (
        <EditInterleavingDescriptionModal
          interleaving={il}
          mutate={mutate}
          close={() => setDescriptionModal(false)}
        />
      )}
      {auditModal && (
        <CompareInterleavingEventsModal
          interleavingId={il.id}
          onClose={() => setAuditModal(false)}
        />
      )}
      {duplicateModal && (
        <InterleavingForm
          onClose={() => setDuplicateModal(false)}
          initialValue={il}
          duplicate
        />
      )}

      {confirmStop && (
        <ConfirmDialog
          title="Stop this interleaving experiment?"
          content={<StopInterleavingWarning />}
          yesText="Stop"
          onConfirm={async () => {
            await stop();
            setConfirmStop(false);
          }}
          onCancel={() => setConfirmStop(false)}
        />
      )}
    </>
  );
}
