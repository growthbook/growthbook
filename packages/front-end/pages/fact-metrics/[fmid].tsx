import { useRouter } from "next/router";
import { useCallback, useEffect, useState } from "react";
import { isFactFunnelMetric } from "shared/experiments";
import { isExternallyManaged } from "shared/validators";
import { ExperimentWithSnapshot } from "shared/types/experiment-snapshot";

import { Box, Flex } from "@radix-ui/themes";
import { EDITS_BLOCKED_REASON } from "@/components/StagedEdits/StagedEditsBar";
import Link from "@/ui/Link";
import Callout from "@/ui/Callout";
import Button from "@/ui/Button";
import Badge from "@/ui/Badge";
import Text from "@/ui/Text";
import useApi from "@/hooks/useApi";
import { useDefinitions } from "@/services/DefinitionsContext";
import LoadingOverlay from "@/components/LoadingOverlay";
import { useAuth } from "@/services/auth";
import PageHead from "@/components/Layout/PageHead";
import MetricWorkspace from "@/components/FactTables/MetricEditor/MetricWorkspace";
import { DetailsPanelLayout, useDetailsPanel } from "@/components/DetailsPanel";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import Tooltip from "@/ui/Tooltip";
import { OfficialBadge } from "@/components/Metrics/MetricName";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import MetricExperiments from "@/components/MetricExperiments/MetricExperiments";
import { TabsTrigger } from "@/ui/Tabs";
import useSessionStagedState from "@/hooks/useSessionStagedState";
import { withViewTransition } from "@/services/viewTransition";
import HistoryTable from "@/components/HistoryTable";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import OpenInExplorerButton from "@/enterprise/components/ProductAnalytics/OpenInExplorerButton";
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/ui/DropdownMenu";
import {
  DetailsPageMenu,
  DetailsPageTabs,
  DetailsPageTitleBar,
  TabCount,
} from "@/components/Layout/DetailsPageHeader";
import OfficialResourceModal from "@/components/OfficialResourceModal";
import { useUser } from "@/services/UserContext";
import useFactMetricFlow from "@/hooks/useFactMetricFlow";
import {
  isMergeAggregationMetric,
  REST_API_ONLY_EDIT_MESSAGE,
} from "@/services/factMetrics";
import {
  PREVIEW_RAIL_WIDTH,
  PREVIEW_RAIL_MIN_CONTENT_WIDTH_PX,
  PREVIEW_RAIL_NARROW_BREAKPOINT_PX,
} from "@/components/FactTables/MetricEditor/PreviewPanel";
import MetricDetailsRail from "@/components/FactTables/MetricEditor/MetricDetailsRail";
import { ReplacedByCallout } from "@/components/Metrics/MetricReplacement";

export default function FactMetricPage() {
  const router = useRouter();
  const { fmid } = router.query;

  // Details: the description alone, from its pencil. Full: everything.
  // Kept for the session, with the edits themselves, so leaving keeps them.
  const [editMode, setEditMode] = useSessionStagedState<
    "details" | "full" | null
  >(typeof fmid === "string" ? `factMetricEdits:${fmid}:mode` : null, null);
  const isEditing = editMode !== null;
  const [renaming, setRenaming] = useState(false);
  // While editing, a rename joins the edit and shows until it's saved.
  const [nameField, setNameField] = useState<{
    value: string;
    set: (name: string) => void;
  } | null>(null);
  // Sections grow or shrink into place as editing starts and ends.
  const switchEditMode = useCallback(
    (mode: "details" | "full" | null) =>
      withViewTransition(() => setEditMode(mode)),
    [setEditMode],
  );
  // Tracking source for an edit started from another page's Edit link.
  const [editSource, setEditSource] = useState("fact-metric");
  const [ribbonEl, setRibbonEl] = useState<HTMLDivElement | null>(null);
  const [previewEl, setPreviewEl] = useState<HTMLDivElement | null>(null);

  const [auditModal, setAuditModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [openDropdown, setOpenDropdown] = useState(false);
  const [showConvertToOfficialModal, setShowConvertToOfficialModal] =
    useState(false);

  const [tab, setTab] = useLocalStorage<string | null>(
    `metricTabbedPageTab__${fmid}`,
    "overview",
  );
  const enterInlineEdit = useCallback(
    (source: string) => {
      setTab("overview");
      setEditSource(source);
      switchEditMode("full");
    },
    [setTab, switchEditMode],
  );
  const {
    edit: editMetric,
    editDisabledReason,
    modal: metricModal,
  } = useFactMetricFlow("fact-metric", { onInlineEdit: enterInlineEdit });
  const activeTab =
    tab === "experiments" || tab === "bandits" ? tab : "overview";
  const preview = useDetailsPanel({
    openKey: "factMetricPreviewOpen",
    widthKey: "factMetricPreviewWidth",
    defaultWidth: PREVIEW_RAIL_WIDTH,
    narrowBreakpointPx: PREVIEW_RAIL_NARROW_BREAKPOINT_PX,
    tab: activeTab,
    homeTab: "overview",
  });
  const { apiCall } = useAuth();

  const { hasCommercialFeature } = useUser();

  const permissionsUtil = usePermissionsUtil();

  const { getFactMetricById, ready, mutateDefinitions, getDatasourceById } =
    useDefinitions();

  const { data: metricExperiments } = useApi<{
    data: ExperimentWithSnapshot[];
  }>(`/metrics/${fmid}/experiments`, {
    shouldRun: () => ready && typeof fmid === "string",
  });
  const experimentCount =
    metricExperiments?.data.filter((e) => e.type !== "multi-armed-bandit")
      .length ?? 0;
  const banditCount =
    metricExperiments?.data.filter((e) => e.type === "multi-armed-bandit")
      .length ?? 0;

  const factMetric = getFactMetricById(fmid as string);
  const externallyManaged = isExternallyManaged(factMetric?.managedBy);
  const canEdit =
    !!factMetric &&
    !externallyManaged &&
    permissionsUtil.canUpdateFactMetric(factMetric, {});
  const canDelete =
    !!factMetric &&
    !externallyManaged &&
    permissionsUtil.canDeleteFactMetric(factMetric);
  const editViaApiOnly = !!factMetric && isMergeAggregationMetric(factMetric);

  const startEditing = () => {
    if (factMetric) editMetric(factMetric);
  };
  const startEditingDetails = () => {
    setEditSource("fact-metric");
    switchEditMode("details");
  };

  useEffect(() => {
    if (!router.isReady || !ready || router.query.edit !== "true") return;
    if (canEdit && !editViaApiOnly && factMetric) {
      const source =
        typeof router.query.source === "string"
          ? router.query.source
          : "fact-metric";
      if (!editMetric(factMetric, source)) return;
    }
    const query = { ...router.query };
    delete query.edit;
    delete query.source;
    void router.replace({ pathname: router.pathname, query }, undefined, {
      shallow: true,
    });
  }, [router, ready, canEdit, editViaApiOnly, factMetric, editMetric]);

  if (!ready) return <LoadingOverlay />;

  if (!factMetric) {
    return (
      <Callout status="error">
        Could not find the requested metric.{" "}
        <Link href="/metrics">Back to all metrics</Link>
      </Callout>
    );
  }

  const datasource = factMetric.datasource
    ? getDatasourceById(factMetric.datasource)
    : null;
  // Product Analytics has no compound exploration.
  const canOpenInExplorer =
    datasource && factMetric?.metricType !== "compound"
      ? permissionsUtil.canRunMetricQueries(datasource)
      : false;

  const editBlockedReason = editViaApiOnly
    ? REST_API_ONLY_EDIT_MESSAGE
    : !canEdit
      ? "You don't have permission to edit this Fact Metric"
      : editDisabledReason;
  const canManageOfficial =
    canEdit &&
    permissionsUtil.canCreateOfficialResources(factMetric) &&
    hasCommercialFeature("manage-official-resources");
  // While a draft is open, a direct save would be lost under it.
  const quickEditBlockedReason =
    isEditing || renaming ? EDITS_BLOCKED_REASON : editBlockedReason;
  const closeMenuAnd = (action: () => void) => () => {
    setOpenDropdown(false);
    action();
  };

  const menu = (
    <DetailsPageMenu
      open={openDropdown}
      onOpenChange={setOpenDropdown}
      disabledReason={isEditing || renaming ? EDITS_BLOCKED_REASON : null}
    >
      <DropdownMenuGroup>
        {canManageOfficial && !factMetric.managedBy && (
          <DropdownMenuItem
            onClick={closeMenuAnd(() => setShowConvertToOfficialModal(true))}
          >
            Convert to Official Metric
          </DropdownMenuItem>
        )}
        {canManageOfficial && factMetric.managedBy === "admin" && (
          <DropdownMenuItem
            confirmation={{
              confirmationTitle: "Remove official status",
              cta: "Remove",
              getConfirmationContent: async () =>
                "Anyone with edit access will be able to change this metric.",
              submit: async () => {
                await apiCall(`/fact-metrics/${factMetric.id}`, {
                  method: "PUT",
                  body: JSON.stringify({ managedBy: "" }),
                });
                await mutateDefinitions();
              },
              closeDropdown: () => setOpenDropdown(false),
            }}
          >
            Remove official status
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={closeMenuAnd(() => setAuditModal(true))}>
          Audit history
        </DropdownMenuItem>
      </DropdownMenuGroup>
      {canEdit || canDelete ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            {canEdit && (
              <DropdownMenuItem
                onClick={async () => {
                  setOpenDropdown(false);
                  await apiCall(`/fact-metrics/${factMetric.id}`, {
                    method: "PUT",
                    body: JSON.stringify({ archived: !factMetric.archived }),
                  });
                  mutateDefinitions();
                }}
              >
                {factMetric.archived ? "Unarchive" : "Archive"}
              </DropdownMenuItem>
            )}
            {canDelete && (
              <DropdownMenuItem
                color="red"
                onClick={closeMenuAnd(() => setShowDeleteModal(true))}
              >
                Delete
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
        </>
      ) : null}
    </DetailsPageMenu>
  );

  const headerButtons = (
    <Flex align="center" gap="3">
      <OpenInExplorerButton
        enabled={canOpenInExplorer}
        disabledReason={
          isEditing
            ? "Save or discard your changes before opening Explorer."
            : null
        }
        // Funnel metrics open in the Funnel Builder, which understands
        // steps; every other type goes to the Metric Explorer as before.
        href={
          isFactFunnelMetric(factMetric)
            ? `/product-analytics/explore/funnel?funnelMetricId=${encodeURIComponent(
                factMetric.id,
              )}`
            : `/product-analytics/explore/metrics?metricId=${encodeURIComponent(
                factMetric.id,
              )}`
        }
        tooltip={
          isFactFunnelMetric(factMetric)
            ? "Open this funnel in the Funnel Builder to explore its steps, break them down by dimension, and try changes without affecting the metric."
            : "Open this Fact Metric in the Product Analytics Explorer to view trends, compare time periods, and slice/dice a metric."
        }
      />
      {isEditing ? null : quickEditBlockedReason ? (
        <Tooltip content={quickEditBlockedReason}>
          <span
            tabIndex={0}
            style={{ cursor: "not-allowed", display: "inline-flex" }}
          >
            <Button disabled style={{ pointerEvents: "none" }}>
              Edit metric
            </Button>
          </span>
        </Tooltip>
      ) : (
        <Button onClick={startEditing}>Edit metric</Button>
      )}
    </Flex>
  );

  return (
    <>
      {metricModal}
      {auditModal && (
        <ModalStandard
          trackingEventModalType=""
          open={true}
          header="Audit Log"
          close={() => setAuditModal(false)}
          size="lg"
          closeCta="Close"
        >
          <HistoryTable type="metric" id={factMetric.id} />
        </ModalStandard>
      )}
      {showConvertToOfficialModal && (
        <OfficialResourceModal
          resourceType="Fact Metric"
          source="fact-metric-page"
          close={() => setShowConvertToOfficialModal(false)}
          onSubmit={async () => {
            await apiCall(`/fact-metrics/${factMetric.id}`, {
              method: "PUT",
              body: JSON.stringify({
                managedBy: "admin",
              }),
            });
            await mutateDefinitions();
          }}
        />
      )}
      {showDeleteModal && (
        <ModalStandard
          trackingEventModalType=""
          header="Delete Fact Metric"
          close={() => setShowDeleteModal(false)}
          open={true}
          cta="Delete"
          ctaColor="red"
          submit={async () => {
            await apiCall(`/fact-metrics/${factMetric.id}`, {
              method: "DELETE",
            });
            mutateDefinitions();
            router.push("/metrics");
          }}
          ctaEnabled={canDelete}
        >
          <Text as="p" mb="0">
            Are you sure you want to delete this metric? This action cannot be
            undone.
          </Text>
        </ModalStandard>
      )}
      <PageHead
        breadcrumb={[
          { display: "Metrics", href: "/metrics" },
          { display: factMetric.name },
        ]}
      />

      <DetailsPageTitleBar
        title={
          <>
            {nameField?.value ?? factMetric.name}
            <OfficialBadge
              type="metric"
              managedBy={factMetric.managedBy || ""}
              iconSize="0.7em"
              ml="1"
              mr="0"
            />
          </>
        }
        name={nameField?.value ?? factMetric.name}
        renameTarget={factMetric.id}
        onRename={
          !canEdit
            ? null
            : nameField
              ? async (name) => nameField.set(name)
              : async (name) => {
                  await apiCall(`/fact-metrics/${factMetric.id}`, {
                    method: "PUT",
                    body: JSON.stringify({ name }),
                  });
                  await mutateDefinitions();
                }
        }
        renameBlockedReason={nameField ? null : quickEditBlockedReason}
        stagesRename={!!nameField}
        nameChanged={!!nameField && nameField.value !== factMetric.name}
        onRenamingChange={setRenaming}
        badges={
          factMetric.archived ? <Badge label="Archived" color="gray" /> : null
        }
        actions={headerButtons}
        menu={menu}
      >
        {factMetric.archived && (
          <Callout status="info" mt="3">
            <strong>This metric is archived.</strong> Existing references will
            continue working, but you will be unable to add this metric to new
            experiments.
          </Callout>
        )}
        <ReplacedByCallout metricId={factMetric.id} />
      </DetailsPageTitleBar>

      <DetailsPageTabs
        value={activeTab}
        onValueChange={setTab}
        triggers={
          <>
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="experiments">
              Experiments
              <TabCount count={experimentCount} />
            </TabsTrigger>
            <TabsTrigger value="bandits">
              Bandits
              <TabCount count={banditCount} />
            </TabsTrigger>
          </>
        }
        detailsOpen={preview.open}
        setDetailsOpen={activeTab === "overview" ? preview.toggle : null}
        panelName="preview"
      />

      <DetailsPanelLayout
        details={preview}
        minContentWidth={PREVIEW_RAIL_MIN_CONTENT_WIDTH_PX}
        footer={<div ref={setRibbonEl} />}
        panel={
          activeTab === "overview" ? (
            <Flex
              ref={setPreviewEl}
              direction="column"
              flexGrow="1"
              minHeight="0"
            />
          ) : null
        }
      >
        <Box className="details-column" pt="2">
          {/* Stays mounted so switching tabs keeps unsaved edits. */}
          <Box display={activeTab === "overview" ? undefined : "none"}>
            <MetricWorkspace
              // Its form and baseline are one metric's, never carried to the next.
              key={factMetric.id}
              ribbonEl={activeTab === "overview" ? ribbonEl : null}
              previewEl={previewEl}
              existing={factMetric}
              isEditing={isEditing}
              detailsOnly={editMode === "details"}
              setIsEditing={(editing) =>
                switchEditMode(editing ? "full" : null)
              }
              mutate={mutateDefinitions}
              source={editSource}
              railDetails={({ type, editType }) => (
                <MetricDetailsRail
                  metric={factMetric}
                  type={type}
                  onEditType={editType}
                  canEdit={canEdit}
                  // Tags, projects and owner save on their own, API-only or not.
                  blockedReason={isEditing ? EDITS_BLOCKED_REASON : null}
                />
              )}
              onEditDetails={
                quickEditBlockedReason ? null : startEditingDetails
              }
              onEditType={
                quickEditBlockedReason || editViaApiOnly ? null : startEditing
              }
              onNameField={setNameField}
            />
          </Box>
          {activeTab === "experiments" && (
            <MetricExperiments
              metric={factMetric}
              dataWithSnapshot={metricExperiments?.data}
              outerClassName=""
            />
          )}
          {activeTab === "bandits" && (
            <MetricExperiments
              metric={factMetric}
              bandits={true}
              dataWithSnapshot={metricExperiments?.data}
              outerClassName=""
            />
          )}
        </Box>
      </DetailsPanelLayout>
    </>
  );
}
