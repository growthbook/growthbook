import { useRouter } from "next/router";
import { useCallback, useEffect, useState } from "react";
import { isFactFunnelMetric } from "shared/experiments";
import { ExperimentWithSnapshot } from "shared/types/experiment-snapshot";

import { Flex, IconButton } from "@radix-ui/themes";
import { PiDotsThreeVertical } from "react-icons/pi";
import Text from "@/ui/Text";
import Heading from "@/ui/Heading";
import Metadata from "@/ui/Metadata";
import Link from "@/ui/Link";
import Callout from "@/ui/Callout";
import Button from "@/ui/Button";
import Badge from "@/ui/Badge";
import useApi from "@/hooks/useApi";
import { useDefinitions } from "@/services/DefinitionsContext";
import LoadingOverlay from "@/components/LoadingOverlay";
import { GBBandit, GBEdit, GBExperiment } from "@/components/Icons";
import { useAuth } from "@/services/auth";
import EditProjectsForm from "@/components/Projects/EditProjectsForm";
import PageHead from "@/components/Layout/PageHead";
import { tagLinkProps } from "@/services/search";
import SortedTags from "@/components/Tags/SortedTags";
import EditTagsForm from "@/components/Tags/EditTagsForm";
import MetricWorkspace from "@/components/FactTables/MetricEditor/MetricWorkspace";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import Tooltip from "@/ui/Tooltip";
import MetricName from "@/components/Metrics/MetricName";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import EditOwnerModal from "@/components/Owner/EditOwnerModal";
import MetricExperiments from "@/components/MetricExperiments/MetricExperiments";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/Tabs";
import HistoryTable from "@/components/HistoryTable";
import Modal from "@/components/Modal";
import OpenInExplorerButton from "@/enterprise/components/ProductAnalytics/OpenInExplorerButton";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/ui/DropdownMenu";
import OfficialResourceModal from "@/components/OfficialResourceModal";
import { useUser } from "@/services/UserContext";
import useFactMetricFlow from "@/hooks/useFactMetricFlow";
import {
  isMergeAggregationMetric,
  REST_API_ONLY_EDIT_MESSAGE,
} from "@/services/factMetrics";
import {
  ReplacedByCallout,
  ReplacesMetadata,
} from "@/components/Metrics/MetricReplacement";

export default function FactMetricPage() {
  const router = useRouter();
  const { fmid } = router.query;

  const [isEditing, setIsEditing] = useState(false);
  // Tracking source for an edit started from another page's Edit link.
  const [editSource, setEditSource] = useState("fact-metric");
  const [actionsContainer, setActionsContainer] =
    useState<HTMLDivElement | null>(null);

  const [editProjectsOpen, setEditProjectsOpen] = useState(false);
  const [editOwnerModal, setEditOwnerModal] = useState(false);
  const [editTagsOpen, setEditTagsOpen] = useState(false);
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
      setIsEditing(true);
    },
    [setTab],
  );
  const {
    edit: editMetric,
    editDisabledReason,
    modal: metricModal,
  } = useFactMetricFlow("fact-metric", { onInlineEdit: enterInlineEdit });
  const activeTab =
    tab === "experiments" || tab === "bandits" ? tab : "overview";
  const { apiCall } = useAuth();

  const { hasCommercialFeature, getOwnerDisplay } = useUser();

  const permissionsUtil = usePermissionsUtil();

  const {
    getFactMetricById,
    ready,
    mutateDefinitions,
    getProjectById,
    projects,
    getDatasourceById,
  } = useDefinitions();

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
  const externallyManaged = ["api", "dbt", "config"].includes(
    factMetric?.managedBy || "",
  );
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

  return (
    <div className="pagecontents container-fluid">
      {metricModal}
      {auditModal && (
        <Modal
          trackingEventModalType=""
          open={true}
          header="Audit Log"
          close={() => setAuditModal(false)}
          size="lg"
          closeCta="Close"
        >
          <HistoryTable type="metric" id={factMetric.id} />
        </Modal>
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
        <Modal
          trackingEventModalType=""
          header={`Delete Metric`}
          close={() => setShowDeleteModal(false)}
          open={true}
          cta="Delete"
          submitColor="danger"
          submit={async () => {
            await apiCall(`/fact-metrics/${factMetric.id}`, {
              method: "DELETE",
            });
            mutateDefinitions();
            setShowDeleteModal(false);
            router.push("/metrics");
          }}
          ctaEnabled={canDelete}
          increasedElevation={true}
        >
          <p>
            Are you sure you want to delete this metric? This action cannot be
            undone.
          </p>
        </Modal>
      )}
      {editProjectsOpen && (
        <EditProjectsForm
          label={
            <>
              Projects{" "}
              <Tooltip
                content={
                  "The dropdown below has been filtered to only include projects where you have permission to update Metrics"
                }
              />
            </>
          }
          value={factMetric.projects}
          permissionRequired={(project) =>
            permissionsUtil.canUpdateFactMetric({ projects: [project] }, {})
          }
          cancel={() => setEditProjectsOpen(false)}
          save={async (projects) => {
            await apiCall(`/fact-metrics/${factMetric.id}`, {
              method: "PUT",
              body: JSON.stringify({
                projects,
              }),
            });
          }}
          mutate={mutateDefinitions}
          entityName="Metric"
        />
      )}
      {editTagsOpen && canEdit && !isEditing && (
        <EditTagsForm
          tags={factMetric.tags || []}
          cancel={() => setEditTagsOpen(false)}
          mutate={mutateDefinitions}
          save={async (tags) => {
            await apiCall(`/fact-metrics/${factMetric.id}`, {
              method: "PUT",
              body: JSON.stringify({ tags }),
            });
          }}
        />
      )}
      {editOwnerModal && (
        <EditOwnerModal
          cancel={() => setEditOwnerModal(false)}
          owner={factMetric.owner}
          save={async (owner) => {
            await apiCall(`/fact-metrics/${factMetric.id}`, {
              method: "PUT",
              body: JSON.stringify({ owner }),
            });
          }}
          mutate={mutateDefinitions}
        />
      )}
      <PageHead
        breadcrumb={[
          { display: "Metrics", href: "/metrics" },
          { display: factMetric.name },
        ]}
      />

      {factMetric.archived && (
        <Callout status="info" mb="2">
          <strong>This metric is archived.</strong> Existing references will
          continue working, but you will be unable to add this metric to new
          experiments.
        </Callout>
      )}
      <ReplacedByCallout metricId={factMetric.id} />
      <Flex align="start" justify="between" gap="2" wrap="wrap" mb="2">
        <Flex align="center" gap="3" wrap="wrap">
          <Heading size="xl" as="h1" overflowWrap="anywhere" mb="0">
            <MetricName id={factMetric.id} officialBadgePosition="right" />
          </Heading>
          {isEditing && (
            <Badge label="Editing" color="pink" variant="solid" radius="full" />
          )}
        </Flex>
        <Flex align="center" gap="2" pr="2" wrap="wrap">
          {!isEditing &&
            (editViaApiOnly || !canEdit || editDisabledReason ? (
              <Tooltip
                content={
                  editViaApiOnly
                    ? REST_API_ONLY_EDIT_MESSAGE
                    : !canEdit
                      ? "You don't have permission to edit this Fact Metric."
                      : editDisabledReason
                }
              >
                <span
                  tabIndex={0}
                  style={{ cursor: "not-allowed", display: "inline-flex" }}
                >
                  <Button
                    variant="soft"
                    disabled
                    style={{ pointerEvents: "none" }}
                  >
                    Edit metric
                  </Button>
                </span>
              </Tooltip>
            ) : (
              <Button variant="soft" onClick={startEditing}>
                Edit metric
              </Button>
            ))}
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
          <DropdownMenu
            disabled={isEditing}
            trigger={
              <IconButton
                disabled={isEditing}
                variant="ghost"
                color="gray"
                radius="full"
                size="2"
                highContrast
                // Ghost's negative margin would eat the row gap.
                style={{ margin: 0 }}
              >
                <PiDotsThreeVertical size={16} />
              </IconButton>
            }
            menuPlacement="end"
            open={openDropdown}
            onOpenChange={setOpenDropdown}
          >
            <DropdownMenuItem
              onClick={() => {
                setOpenDropdown(false);
                startEditing();
              }}
              disabled={!canEdit || editViaApiOnly || !!editDisabledReason}
            >
              <Tooltip
                content={
                  editViaApiOnly
                    ? REST_API_ONLY_EDIT_MESSAGE
                    : !canEdit
                      ? "You don't have permission to edit this Fact Metric."
                      : editDisabledReason
                }
                enabled={editViaApiOnly || !canEdit || !!editDisabledReason}
              >
                <span>Edit metric</span>
              </Tooltip>
            </DropdownMenuItem>
            {canEdit &&
            !factMetric.managedBy &&
            permissionsUtil.canCreateOfficialResources(factMetric) &&
            hasCommercialFeature("manage-official-resources") ? (
              <DropdownMenuItem
                onClick={() => {
                  setOpenDropdown(false);
                  setShowConvertToOfficialModal(true);
                }}
              >
                Convert to Official Metric
              </DropdownMenuItem>
            ) : null}
            {canEdit &&
            factMetric.managedBy === "admin" &&
            permissionsUtil.canCreateOfficialResources(factMetric) &&
            hasCommercialFeature("manage-official-resources") ? (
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
            ) : null}
            <DropdownMenuItem
              onClick={() => {
                setOpenDropdown(false);
                setAuditModal(true);
              }}
            >
              Audit log
            </DropdownMenuItem>
            {canEdit || canDelete ? <DropdownMenuSeparator /> : null}
            {canEdit && (
              <DropdownMenuItem
                onClick={async () => {
                  setOpenDropdown(false);
                  await apiCall(`/fact-metrics/${factMetric.id}`, {
                    method: "PUT",
                    body: JSON.stringify({
                      archived: !factMetric.archived,
                    }),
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
                onClick={() => {
                  setOpenDropdown(false);
                  setShowDeleteModal(true);
                }}
              >
                Delete
              </DropdownMenuItem>
            )}
          </DropdownMenu>
          <div
            ref={setActionsContainer}
            // Centers the portaled Cancel/Save on the row if this box grows.
            style={{
              display: "flex",
              alignItems: "center",
              minHeight: isEditing ? 32 : 0,
              minWidth: 1,
            }}
          />
        </Flex>
      </Flex>
      <Flex gap="4" align="center" wrap="wrap">
        {projects.length > 0 && (
          <Metadata
            label="Projects"
            value={
              <Flex gap="1" align="center">
                {factMetric.projects.length > 0 ? (
                  <Text weight="regular" color="text-mid">
                    {factMetric.projects
                      .map((p) => getProjectById(p)?.name || p)
                      .join(", ")}
                  </Text>
                ) : (
                  <Text weight="regular" color="text-mid" fontStyle="italic">
                    All Projects
                  </Text>
                )}
                {canEdit && !isEditing && (
                  <Link
                    onClick={(e) => {
                      e.preventDefault();
                      setEditProjectsOpen(true);
                    }}
                  >
                    <GBEdit />
                  </Link>
                )}
              </Flex>
            }
          />
        )}
        <Metadata
          label="Owner"
          value={
            <Flex gap="1" align="center">
              <Text weight="regular" color="text-mid">
                {getOwnerDisplay(factMetric.owner) || "None"}
              </Text>
              {canEdit && !isEditing && (
                <Link onClick={() => setEditOwnerModal(true)}>
                  <GBEdit />
                </Link>
              )}
            </Flex>
          }
        />
        <Metadata
          label="Data source"
          value={
            <Link
              href={`/datasources/${factMetric.datasource}`}
              className="font-weight-bold"
            >
              {datasource?.name || "Unknown"}
            </Link>
          }
        />
        <ReplacesMetadata replaces={factMetric.replaces} />
      </Flex>

      {!isEditing && (
        <Flex align="center" gap="2" wrap="wrap" mt="3">
          <Text weight="medium">Tags:</Text>
          {factMetric.tags?.length ? (
            <SortedTags
              tags={factMetric.tags}
              {...tagLinkProps("metrics")}
              useFlex
              shouldShowEllipsis={false}
            />
          ) : (
            <Text size="sm" color="text-mid">
              No tags
            </Text>
          )}
          {canEdit && (
            <Link aria-label="Edit tags" onClick={() => setEditTagsOpen(true)}>
              <GBEdit />
            </Link>
          )}
        </Flex>
      )}

      <Tabs value={activeTab} onValueChange={setTab} mt="4">
        <TabsList aria-label="Metric navigation" mb="4">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="experiments">
            <Flex align="center" gap="1">
              <GBExperiment />
              Experiments
              <Badge label={String(experimentCount)} color="gray" ml="2" />
            </Flex>
          </TabsTrigger>
          <TabsTrigger value="bandits">
            <Flex align="center" gap="1">
              <GBBandit />
              Bandits
              <Badge label={String(banditCount)} color="gray" ml="2" />
            </Flex>
          </TabsTrigger>
        </TabsList>

        {/* Keep the form mounted so navigating tabs preserves unsaved edits. */}
        <TabsContent value="overview" forceMount>
          <MetricWorkspace
            actionsContainer={actionsContainer}
            existing={factMetric}
            isEditing={isEditing}
            setIsEditing={setIsEditing}
            mutate={mutateDefinitions}
            source={editSource}
          />
        </TabsContent>

        <TabsContent value="experiments">
          <MetricExperiments
            metric={factMetric}
            dataWithSnapshot={metricExperiments?.data}
          />
        </TabsContent>

        <TabsContent value="bandits">
          <MetricExperiments
            metric={factMetric}
            bandits={true}
            dataWithSnapshot={metricExperiments?.data}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
