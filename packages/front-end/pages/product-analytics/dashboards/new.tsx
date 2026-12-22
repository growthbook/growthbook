import React, { useState, useCallback } from "react";
import { useRouter } from "next/router";
import {
  DEFAULT_DASHBOARD_GLOBAL_CONTROLS,
  DashboardBlockInterface,
  DashboardBlockInterfaceOrData,
  DashboardBlockType,
  DashboardInterface,
} from "shared/enterprise";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import { useAuth } from "@/services/auth";
import DashboardWorkspace from "@/enterprise/components/Dashboards/DashboardWorkspace";
import DashboardSnapshotProvider from "@/enterprise/components/Dashboards/DashboardSnapshotProvider";
import {
  SubmitDashboard,
  UpdateDashboardArgs,
} from "@/enterprise/components/Dashboards/DashboardsTab";
import PremiumCallout from "@/ui/PremiumCallout";
import { useDashboards } from "@/hooks/useDashboards";
import { useDashboardBuilderEnabled } from "@/enterprise/components/Dashboards/useDashboardBuilderChat";
import { BLOCK_TYPE_INFO } from "@/enterprise/components/Dashboards/DashboardEditor/dashboardBlockTypes";
import DashboardBuilderEmptyState from "@/enterprise/components/Dashboards/DashboardBuilderEmptyState";

export function createTemporaryDashboard(
  userId: string | undefined,
  project: string | undefined,
  experimentId?: string,
): DashboardInterface {
  const now = new Date();
  return {
    id: "new",
    uid: "new",
    organization: "", // Will be set by backend
    experimentId: experimentId,
    isDefault: false,
    isDeleted: false,
    userId: userId || "",
    editLevel: "private",
    shareLevel: experimentId ? "published" : "private",
    enableAutoUpdates: false,
    title: "Untitled Dashboard",
    blocks: [],
    globalControls: DEFAULT_DASHBOARD_GLOBAL_CONTROLS,
    projects: project ? [project] : [],
    dateCreated: now,
    dateUpdated: now,
  };
}

function BlankDashboardPage() {
  const { project } = useDefinitions();
  const { userId, hasCommercialFeature } = useUser();
  const { apiCall } = useAuth();
  const router = useRouter();
  const { mutateDashboards } = useDashboards(false);
  const { block } = router.query;

  const [dashboard, setDashboard] = useState<DashboardInterface>(() =>
    createTemporaryDashboard(userId, project),
  );

  const handleSubmitDashboard: SubmitDashboard<UpdateDashboardArgs> =
    useCallback(
      async (args) => {
        const method = args.dashboardId === "new" ? "POST" : "PUT";
        const url =
          method === "POST" ? "/dashboards" : `/dashboards/${args.dashboardId}`;

        const res = await apiCall<{
          status: number;
          dashboard: DashboardInterface;
        }>(url, {
          method,
          body: JSON.stringify(
            method === "POST"
              ? {
                  title: args.data.title || dashboard.title,
                  editLevel: args.data.editLevel || dashboard.editLevel,
                  shareLevel: args.data.shareLevel || dashboard.shareLevel,
                  enableAutoUpdates:
                    args.data.enableAutoUpdates ?? dashboard.enableAutoUpdates,
                  experimentId: "",
                  projects: dashboard.projects || [],
                  blocks: args.data.blocks || dashboard.blocks,
                  globalControls:
                    args.data.globalControls ?? dashboard.globalControls,
                  comparison: args.data.comparison ?? dashboard.comparison,
                  updateSchedule:
                    args.data.updateSchedule || dashboard.updateSchedule,
                  userId: args.data.userId || dashboard.userId,
                }
              : {
                  blocks: args.data.blocks,
                  title: args.data.title ?? dashboard.title,
                  shareLevel: args.data.shareLevel ?? dashboard.shareLevel,
                  editLevel: args.data.editLevel ?? dashboard.editLevel,
                  enableAutoUpdates:
                    args.data.enableAutoUpdates ?? dashboard.enableAutoUpdates,
                  updateSchedule:
                    args.data.updateSchedule ?? dashboard.updateSchedule,
                  userId: args.data.userId,
                  globalControls: args.data.globalControls,
                  // See the note in [did].tsx: "off" must serialize explicitly.
                  ...("comparison" in args.data
                    ? { comparison: args.data.comparison ?? { enabled: false } }
                    : {}),
                },
          ),
        });

        setDashboard(res.dashboard);
        return { dashboardId: res.dashboard.id };
      },
      [apiCall, dashboard],
    );

  const handleClose = useCallback(
    (savedDashboardId?: string) => {
      if (savedDashboardId) {
        // If we have a saved dashboard ID, navigate to it
        router.push(`/product-analytics/dashboards/${savedDashboardId}`);
      } else if (dashboard.id === "new") {
        // If the user hasn't saved the dashboard, navigate back to the dashboards list
        router.push("/product-analytics/dashboards");
      } else {
        // Navigate to the dashboard page
        router.push(`/product-analytics/dashboards/${dashboard.id}`);
      }
    },
    [dashboard.id, router],
  );

  if (!hasCommercialFeature("product-analytics-dashboards")) {
    return (
      <div className="container-fluid pagecontents">
        <PremiumCallout
          id="product-analytics-new-dashboard"
          dismissible={false}
          commercialFeature="product-analytics-dashboards"
        >
          Use of Product Analytics Dashboards requires a paid plan
        </PremiumCallout>
      </div>
    );
  }

  return (
    <DashboardSnapshotProvider
      experiment={undefined}
      dashboard={dashboard}
      mutateDefinitions={mutateDashboards}
    >
      <DashboardWorkspace
        isTabActive={true}
        experiment={null}
        dashboard={dashboard}
        mutate={mutateDashboards}
        submitDashboard={handleSubmitDashboard}
        close={handleClose}
        dashboardFirstSave={true}
        initialBlockType={
          typeof block === "string" && block in BLOCK_TYPE_INFO
            ? (block as DashboardBlockType)
            : undefined
        }
        updateTemporaryDashboard={(update: {
          blocks?: DashboardBlockInterfaceOrData<DashboardBlockInterface>[];
          globalControls?: DashboardInterface["globalControls"];
          comparison?: DashboardInterface["comparison"];
        }) => {
          setDashboard((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              ...(update.blocks !== undefined ? { blocks: update.blocks } : {}),
              ...(update.globalControls !== undefined
                ? { globalControls: update.globalControls }
                : {}),
              ...("comparison" in update
                ? { comparison: update.comparison }
                : {}),
            } as DashboardInterface;
          });
        }}
      />
    </DashboardSnapshotProvider>
  );
}

export default function NewDashboardPage() {
  const router = useRouter();
  const canUseBuilder = useDashboardBuilderEnabled();

  if (!canUseBuilder) return <BlankDashboardPage />;
  // Waits for the query, which says whether to skip the builder.
  if (!router.isReady) return null;
  if (router.query.blank !== undefined) return <BlankDashboardPage />;
  return <DashboardBuilderEmptyState />;
}
