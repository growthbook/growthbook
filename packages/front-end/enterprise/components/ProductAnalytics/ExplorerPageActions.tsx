import { useState } from "react";
import { Flex, IconButton } from "@radix-ui/themes";
import { PiLink } from "react-icons/pi";
import { useExplorerContext } from "@/enterprise/components/ProductAnalytics/ExplorerContext";
import { stripExplorerDraftFields } from "@/enterprise/components/ProductAnalytics/util";
import SaveToDashboardModal, {
  canSaveToDashboard,
} from "@/enterprise/components/ProductAnalytics/SaveToDashboardModal";
import PaidFeatureBadge from "@/components/GetStarted/PaidFeatureBadge";
import ShareUrlPopover from "@/ui/ShareUrlPopover";
import Tooltip from "@/components/Tooltip/Tooltip";
import Button from "@/ui/Button";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import track from "@/services/track";
import UpgradeModal from "@/components/Settings/UpgradeModal";
import styles from "./ExplorerPageActions.module.scss";

export default function ExplorerPageActions() {
  const [showSaveToDashboardModal, setShowSaveToDashboardModal] =
    useState(false);
  const [showUpgradeModal, setShowUpgradeModal] = useState(false);
  const {
    draftExploreState,
    exploration,
    compareEnabled,
    comparisonMode,
    comparisonExploration,
    loading,
    isSubmittable,
    isStale,
    needsFetch,
    trackingSource,
    linkedFunnelMetricId,
  } = useExplorerContext();
  const { project } = useDefinitions();
  const { hasCommercialFeature, permissionsUtil } = useUser();
  const canCreateDashboards = permissionsUtil.canCreateGeneralDashboards({
    projects: [project],
  });
  const canEditDashboards = permissionsUtil.canUpdateGeneralDashboards(
    { projects: [project] },
    {},
  );
  const hasDashboardsFeature = hasCommercialFeature(
    "product-analytics-dashboards",
  );
  const saveToDashboardDisabledReason =
    !canEditDashboards && !canCreateDashboards
      ? "You do not have permission to create or edit dashboards in this project."
      : !isSubmittable
        ? "Configure a valid exploration before saving."
        : loading || isStale || needsFetch
          ? "Run the updated exploration before saving to a dashboard."
          : undefined;

  return (
    <>
      {showSaveToDashboardModal && (
        <SaveToDashboardModal
          close={() => setShowSaveToDashboardModal(false)}
          config={stripExplorerDraftFields(draftExploreState)}
          exploration={exploration}
          compareEnabled={compareEnabled}
          previousTimeFrame={draftExploreState.previousTimeFrame ?? null}
          comparisonMode={comparisonMode}
          linkedFunnelMetricId={linkedFunnelMetricId}
          comparisonExplorationId={comparisonExploration?.id ?? null}
          trackingSource={trackingSource}
        />
      )}
      {showUpgradeModal && (
        <UpgradeModal
          close={() => setShowUpgradeModal(false)}
          source="product-analytics-explorer"
          commercialFeature="product-analytics-dashboards"
        />
      )}
      {/* minWidth 0 lets the label truncate in a narrow sidebar instead of
          wrapping onto two lines and overflowing the button. */}
      <Flex align="center" gap="2" minWidth="0">
        {canSaveToDashboard(draftExploreState.type) ? (
          <Tooltip
            body={saveToDashboardDisabledReason || ""}
            shouldDisplay={!!saveToDashboardDisabledReason}
            className={styles.saveButtonTrigger}
          >
            <Button
              size="md"
              truncate
              // The badge renders nothing when the feature is available, but a
              // non-null icon still takes a gap slot and pushes the label over.
              icon={
                hasDashboardsFeature ? undefined : (
                  <PaidFeatureBadge
                    commercialFeature="product-analytics-dashboards"
                    useTip={false}
                    inheritColor
                  />
                )
              }
              disabled={!!saveToDashboardDisabledReason}
              onClick={() => {
                if (!hasDashboardsFeature) {
                  setShowUpgradeModal(true);
                } else {
                  setShowSaveToDashboardModal(true);
                }
              }}
            >
              Save to Dashboard
            </Button>
          </Tooltip>
        ) : null}
        <ShareUrlPopover
          title="Share this exploration"
          description="Anyone in your organization with read access to the Data Source this exploration uses, can open this exploration."
          trigger={
            <IconButton
              size="2"
              variant="solid"
              color="violet"
              aria-label="Share exploration link"
              className={styles.shareButton}
              style={{ height: 32, width: 32 }}
            >
              <PiLink size={20} />
            </IconButton>
          }
          side="bottom"
          align="end"
          onCopy={
            trackingSource
              ? () => {
                  track("Product Analytics Explorer: Copy Link Clicked", {
                    source: trackingSource,
                    type: draftExploreState.type,
                    chart_type: draftExploreState.chartType,
                  });
                }
              : undefined
          }
        />
      </Flex>
    </>
  );
}
