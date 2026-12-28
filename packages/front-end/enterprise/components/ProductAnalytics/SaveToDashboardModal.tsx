import { useState } from "react";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import { AppFeatures } from "shared/types/app-features";
import { useForm } from "react-hook-form";
import { useRouter } from "next/router";
import { Flex, Box } from "@radix-ui/themes";
import Collapsible from "react-collapsible";
import { PiCaretRightFill } from "react-icons/pi";
import {
  DEFAULT_DASHBOARD_GLOBAL_CONTROLS,
  DashboardInterface,
  DashboardEditLevel,
  DashboardShareLevel,
  DashboardUpdateSchedule,
  getBlockData,
} from "shared/enterprise";
import {
  DatasetType,
  ExplorationConfig,
  ComparisonMode,
  ExplorationDateRange,
  ProductAnalyticsExploration,
} from "shared/validators";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Field from "@/components/Forms/Field";
import SelectField from "@/components/Forms/SelectField";
import MultiSelectField from "@/ui/MultiSelectField";
import Checkbox from "@/ui/Checkbox";
import RadioGroup from "@/ui/RadioGroup";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import { useDashboards } from "@/hooks/useDashboards";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import { useDefinitions } from "@/services/DefinitionsContext";
import {
  defaultUpdateSchedules,
  defaultFormInit,
} from "@/enterprise/components/Dashboards/DashboardModal";
import { useCronValidation } from "@/enterprise/components/Dashboards/useCronValidation";
import DashboardUpdateScheduleSelector from "@/enterprise/components/Dashboards/DashboardUpdateScheduleSelector";
import track from "@/services/track";

/** Null for dataset types dashboards can't hold a block for yet. Callers gate
 *  on this rather than assuming — see DASHBOARD_UNSUPPORTED_DATASET. */
function datasetTypeToBlockType(
  type: DatasetType,
):
  | "metric-exploration"
  | "fact-table-exploration"
  | "data-source-exploration"
  | "sql-exploration"
  | "funnel-exploration"
  | null {
  switch (type) {
    case "metric":
      return "metric-exploration";
    case "fact_table":
      return "fact-table-exploration";
    case "data_source":
      return "data-source-exploration";
    case "sql":
      return "sql-exploration";
    case "funnel":
      return "funnel-exploration";
    case "journey":
    case "population":
      return null;
    default: {
      const exhaustive: never = type;
      return exhaustive;
    }
  }
}

const DASHBOARD_UNSUPPORTED_DATASET =
  "This exploration type can't be saved to a dashboard yet.";

/** Gate the Save to Dashboard control on this so the modal is never opened for
 *  a dataset type that has no block to save into. */
export function canSaveToDashboard(type: DatasetType): boolean {
  return datasetTypeToBlockType(type) !== null;
}

interface Props {
  close: () => void;
  config: ExplorationConfig;
  exploration: ProductAnalyticsExploration | null;
  /** Whether the explorer is currently comparing periods. */
  compareEnabled?: boolean;
  /** The comparison (previous) window the explorer submitted, if any. */
  previousTimeFrame?: ExplorationDateRange | null;
  /** How the previous window is derived; only `custom` persists the window. */
  comparisonMode?: ComparisonMode;
  /** Current comparison exploration id, to seed the block before first refresh. */
  comparisonExplorationId?: string | null;
  /** Funnel metric the exploration was loaded from, if any. */
  linkedFunnelMetricId?: string | null;
  trackingSource?: string;
}

export default function SaveToDashboardModal({
  close,
  config,
  exploration,
  compareEnabled = false,
  previousTimeFrame = null,
  comparisonMode = "previousPeriod",
  comparisonExplorationId = null,
  linkedFunnelMetricId = null,
  trackingSource,
}: Props) {
  const router = useRouter();
  const { dashboards, dashboardsMap, mutateDashboards } = useDashboards(false);
  const { projects, project } = useDefinitions();
  const { hasCommercialFeature, permissionsUtil } = useUser();
  const { apiCall } = useAuth();
  const builderOn = useFeatureIsOn<AppFeatures>("new-dashboard-builder");

  const [createOrAdd, setCreateOrAdd] = useState<"new" | "existing">(
    dashboards.length === 0 ? "new" : "existing",
  );
  const [selectedDashboardId, setSelectedDashboardId] = useState<
    string | undefined
  >(undefined);

  const hasSharing = hasCommercialFeature("product-analytics-dashboards");

  const form = useForm<{
    title: string;
    chartTitle: string;
    shareLevel: DashboardShareLevel;
    editLevel: DashboardEditLevel;
    enableAutoUpdates: boolean;
    updateSchedule?: DashboardUpdateSchedule;
    projects: string[];
  }>({
    defaultValues: {
      ...defaultFormInit,
      enableAutoUpdates: true,
      updateSchedule: defaultUpdateSchedules.stale,
      projects: project ? [project] : [],
      chartTitle: "",
    },
  });

  const currentUpdateSchedule = form.watch("updateSchedule");
  const { cronString, cronError } = useCronValidation(currentUpdateSchedule);

  const projectsOptions = projects.map((p) => ({
    label: p.name,
    value: p.id,
  }));

  const handleSubmit = async () => {
    const blockType = datasetTypeToBlockType(config.dataset.type);
    // The Save to Dashboard control is hidden for these, so this is a
    // belt-and-braces guard rather than a path users can reach.
    if (!blockType) throw new Error(DASHBOARD_UNSUPPORTED_DATASET);
    // Persist the comparison so dashboards can show it and roll it on refresh.
    // Only `custom` needs its window stored; every other mode re-derives it each
    // refresh so it rolls with the primary range.
    const comparison = compareEnabled
      ? {
          enabled: true,
          mode: comparisonMode,
          previousTimeFrame:
            comparisonMode === "custom"
              ? (previousTimeFrame ?? undefined)
              : undefined,
        }
      : undefined;
    const newBlock = {
      type: blockType,
      title: form.watch("chartTitle"),
      description: "",
      explorerAnalysisId: exploration?.id ?? "",
      config,
      ...(comparison ? { comparison } : {}),
      ...(comparison && comparisonExplorationId
        ? { comparisonExplorerAnalysisId: comparisonExplorationId }
        : {}),
      ...(blockType === "funnel-exploration" && linkedFunnelMetricId
        ? { linkedFunnelMetricId }
        : {}),
    };

    let dashboardId: string;
    let addedToDraft = false;

    if (createOrAdd === "new") {
      const formValues = form.getValues();
      const res = await apiCall<{
        status: number;
        dashboard: DashboardInterface;
      }>(`/dashboards`, {
        method: "POST",
        body: JSON.stringify({
          title: formValues.title,
          shareLevel: formValues.shareLevel,
          editLevel: formValues.editLevel,
          enableAutoUpdates: formValues.enableAutoUpdates,
          updateSchedule: formValues.updateSchedule,
          projects: formValues.projects,
          experimentId: "",
          blocks: [newBlock],
          // Seed new dashboard with the exploration's date range.
          globalControls: {
            ...DEFAULT_DASHBOARD_GLOBAL_CONTROLS,
            dateRange: { ...config.dateRange },
          },
        }),
      });
      if (res.status !== 200) throw new Error("Failed to create dashboard");
      dashboardId = res.dashboard.id;
    } else {
      if (!selectedDashboardId) throw new Error("Please select a dashboard");
      const selectedDashboard = dashboardsMap.get(selectedDashboardId);
      if (!selectedDashboard) throw new Error("Dashboard not found");

      // Off, only a dashboard versioned while it was on can have a draft.
      const { draft } =
        builderOn || !selectedDashboard.publishedVersion
          ? { draft: null }
          : await apiCall<{ draft: unknown }>(
              `/dashboards/${selectedDashboardId}/draft`,
            );
      if (builderOn || draft) {
        // Content edits go to the draft; a direct one is refused while a draft exists.
        await apiCall(`/dashboards/${selectedDashboardId}/draft/ops`, {
          method: "POST",
          body: JSON.stringify({ op: "add-block", block: newBlock }),
        });
        addedToDraft = true;
      } else {
        const updatedBlocks = [
          ...(selectedDashboard.blocks || []).map(getBlockData),
          newBlock,
        ];
        const res = await apiCall<{
          status: number;
          dashboard: DashboardInterface;
        }>(`/dashboards/${selectedDashboardId}`, {
          method: "PUT",
          body: JSON.stringify({ blocks: updatedBlocks }),
        });
        if (res.status !== 200)
          throw new Error("Failed to add block to dashboard");
      }
      dashboardId = selectedDashboardId;
    }

    mutateDashboards();

    if (trackingSource) {
      track("Product Analytics Explorer: Saved To Dashboard", {
        source: trackingSource,
        type: config.type,
        chart_type: config.chartType,
        target: createOrAdd === "new" ? "new-dashboard" : "existing-dashboard",
      });
    }

    // A chart added to a draft is not on the published view.
    router.push(
      `/product-analytics/dashboards/${dashboardId}${
        addedToDraft ? "?view=draft" : ""
      }`,
    );
  };

  const ctaEnabled =
    !!form.watch("chartTitle").trim() &&
    (createOrAdd === "existing"
      ? !!selectedDashboardId
      : !!form.watch("title").trim() && !cronError);

  return (
    <ModalStandard
      trackingEventModalType="save-to-dashboard"
      submit={handleSubmit}
      open={true}
      header="Save to Dashboard"
      cta={createOrAdd === "existing" ? "Add to Dashboard" : "Create Dashboard"}
      ctaEnabled={ctaEnabled}
      close={close}
    >
      <Flex direction="column" gap="3">
        <Flex direction="column" gap="2">
          <Text as="label" weight="semibold">
            Chart Title
          </Text>
          <Field
            size="legacy"
            placeholder="Chart title"
            {...form.register("chartTitle")}
          />
        </Flex>
        <Flex direction="column" gap="2">
          <Text as="label" weight="semibold">
            Save to...
          </Text>
          <RadioGroup
            options={[
              {
                label: "Existing dashboard",
                value: "existing",
                disabled: dashboards.length === 0,
              },
              {
                label: "New dashboard",
                value: "new",
                disabled:
                  !permissionsUtil.canCreateGeneralDashboards({
                    projects: [project],
                  }) ||
                  !permissionsUtil.canCreateGeneralDashboards({ projects: [] }),
              },
            ]}
            value={createOrAdd}
            setValue={(value) => setCreateOrAdd(value as "new" | "existing")}
          />
        </Flex>
        {createOrAdd === "existing" ? (
          <SelectField
            size="legacy"
            options={dashboards
              .filter((dashboard) =>
                permissionsUtil.canUpdateGeneralDashboards(
                  { projects: dashboard.projects },
                  {},
                ),
              )
              .map((filteredDashboard) => ({
                label: filteredDashboard.title,
                value: filteredDashboard.id,
              }))}
            label="Select Existing Dashboard"
            value={selectedDashboardId || ""}
            onChange={(value) => setSelectedDashboardId(value)}
          />
        ) : (
          <Flex direction="column">
            <Field
              size="legacy"
              label="Name"
              placeholder="Dashboard name"
              {...form.register("title")}
            />
            <MultiSelectField
              legacyHeight
              label="Projects"
              placeholder="All projects"
              options={projectsOptions}
              value={form.watch("projects")}
              onChange={(value) => form.setValue("projects", value)}
            />
            <Box mt="2">
              <Collapsible
                trigger={
                  <Link className="font-weight-bold">
                    <Text>
                      <PiCaretRightFill className="chevron mr-1" />
                      Advanced Settings
                    </Text>
                  </Link>
                }
                open={false}
                transitionTime={100}
              >
                <Box className="bg-highlight rounded p-3" mt="3">
                  <Flex direction="column" gap="4">
                    <SelectField
                      size="legacy"
                      label="View access"
                      containerClassName="mb-0"
                      disabled={!hasSharing}
                      helpText={
                        !hasSharing
                          ? "Your organization's plan does not support sharing dashboards"
                          : undefined
                      }
                      options={[
                        { label: "Organization members", value: "published" },
                        { label: "Only me", value: "private" },
                      ]}
                      value={form.watch("shareLevel")}
                      onChange={(value) => {
                        form.setValue(
                          "shareLevel",
                          value as DashboardShareLevel,
                        );
                        if (value === "private")
                          form.setValue("editLevel", "private");
                      }}
                    />
                    <SelectField
                      size="legacy"
                      label="Edit access"
                      containerClassName="mb-0"
                      disabled={
                        !hasSharing || form.watch("shareLevel") === "private"
                      }
                      helpText={
                        !hasSharing
                          ? "Your organization's plan does not support sharing dashboards"
                          : undefined
                      }
                      options={[
                        {
                          label:
                            "Any organization members with editing permission",
                          value: "published",
                        },
                        { label: "Only me", value: "private" },
                      ]}
                      value={form.watch("editLevel")}
                      onChange={(value) =>
                        form.setValue("editLevel", value as DashboardEditLevel)
                      }
                    />
                    <Checkbox
                      label="Auto-update dashboard data"
                      value={form.watch("enableAutoUpdates")}
                      setValue={(checked) => {
                        form.setValue("enableAutoUpdates", checked);
                        form.setValue(
                          "updateSchedule",
                          checked ? defaultUpdateSchedules.stale : undefined,
                        );
                      }}
                    />
                    {form.watch("enableAutoUpdates") && (
                      <DashboardUpdateScheduleSelector
                        currentUpdateSchedule={currentUpdateSchedule}
                        cronString={cronString}
                        cronError={cronError}
                        onHoursChange={(hours) =>
                          form.setValue("updateSchedule.hours", hours)
                        }
                        onCronChange={(cron) =>
                          form.setValue("updateSchedule", {
                            type: "cron",
                            cron,
                          })
                        }
                        onScheduleTypeChange={(type) =>
                          form.setValue(
                            "updateSchedule",
                            defaultUpdateSchedules[type],
                          )
                        }
                      />
                    )}
                  </Flex>
                </Box>
              </Collapsible>
            </Box>
          </Flex>
        )}
      </Flex>
    </ModalStandard>
  );
}
