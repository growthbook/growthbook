import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/router";
import {
  DashboardInterface,
  DashboardBlockInterface,
  DashboardBlockInterfaceOrData,
} from "shared/enterprise";
import { withErrorBoundary } from "@sentry/nextjs";
import useApi from "@/hooks/useApi";
import LoadingOverlay from "@/components/LoadingOverlay";
import DashboardEditor from "@/enterprise/components/Dashboards/DashboardEditor";
import DashboardWorkspace from "@/enterprise/components/Dashboards/DashboardWorkspace";
import { useAuth } from "@/services/auth";
import DashboardSnapshotProvider from "@/enterprise/components/Dashboards/DashboardSnapshotProvider";
import PageHead from "@/components/Layout/PageHead";
import { useUser } from "@/services/UserContext";
import Callout from "@/ui/Callout";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import UpgradeModal from "@/components/Settings/UpgradeModal";
import PremiumCallout from "@/ui/PremiumCallout";
import DashboardBuilderView from "@/enterprise/components/Dashboards/DashboardBuilderView";

function SingleDashboardPage() {
  const router = useRouter();
  const { did } = router.query;
  const dashboardId = typeof did === "string" ? did : "";
  const { data, isLoading, error, mutate } = useApi<{
    dashboard: DashboardInterface;
  }>(`/dashboards/${dashboardId}`, {
    shouldRun: () => router.isReady && Boolean(dashboardId),
  });
  const dashboard = data?.dashboard;
  const [isEditing, setIsEditing] = useState(false);
  const [initialEditBlockIndex, setInitialEditBlockIndex] = useState<
    number | null
  >(null);
  const { hasCommercialFeature, userId } = useUser();
  const [showUpgradeModal, setShowUpgradeModal] = useState(false);
  const { apiCall } = useAuth();
  const permissionsUtil = usePermissionsUtil();

  const canUpdateDashboards = permissionsUtil.canCreateAnalyses(
    dashboard?.projects,
  );
  const isOwner = !!dashboard?.userId && userId === dashboard.userId;
  const isAdmin = permissionsUtil.canSuperDeleteReport();
  const canManage = isOwner || isAdmin;
  const canEdit =
    canManage || (dashboard?.editLevel === "published" && canUpdateDashboards);

  const [blocks, setBlocks] = useState<
    DashboardBlockInterfaceOrData<DashboardBlockInterface>[]
  >([]);
  const [globalControls, setGlobalControls] =
    useState<DashboardInterface["globalControls"]>();
  const [dashboardComparison, setDashboardComparison] =
    useState<DashboardInterface["comparison"]>();
  useEffect(() => {
    if (dashboard) {
      setBlocks(dashboard.blocks);
      setGlobalControls(dashboard.globalControls);
      setDashboardComparison(dashboard.comparison);
    } else {
      setBlocks([]);
      setGlobalControls(undefined);
      setDashboardComparison(undefined);
    }
  }, [dashboard]);

  const enterEditModeForBlock = useCallback((blockIndex: number) => {
    setInitialEditBlockIndex(blockIndex);
    setIsEditing(true);
  }, []);

  const submitDashboard = useCallback(
    async ({
      method,
      dashboardId,
      data,
    }: {
      method: "PUT" | "POST";
      dashboardId?: string;
      data: {
        title?: DashboardInterface["title"];
        editLevel?: DashboardInterface["editLevel"];
        enableAutoUpdates?: DashboardInterface["enableAutoUpdates"];
        blocks?: DashboardBlockInterfaceOrData<DashboardBlockInterface>[];
        userId?: string;
        globalControls?: DashboardInterface["globalControls"];
        comparison?: DashboardInterface["comparison"];
      };
    }) => {
      const res = (await apiCall(
        `/dashboards/${method === "PUT" ? dashboardId : ""}`,
        {
          method,
          body: JSON.stringify(
            method === "PUT"
              ? {
                  blocks: data.blocks,
                  title: data.title,
                  editLevel: data.editLevel,
                  enableAutoUpdates: data.enableAutoUpdates,
                  userId: data.userId,
                  globalControls: data.globalControls,
                  // Undefined drops out of the body and reads as "leave alone",
                  // so "off" must be explicit. Keyed on presence, not value.
                  ...("comparison" in data
                    ? { comparison: data.comparison ?? { enabled: false } }
                    : {}),
                }
              : data,
          ),
        },
      )) as { status: number; dashboard: DashboardInterface };
      if (res.status === 200) {
        await mutate(
          { dashboard: res.dashboard },
          {
            revalidate: false,
          },
        );
        return { dashboardId: res.dashboard.id };
      } else {
        throw new Error("Failed to save dashboard");
      }
    },
    [apiCall, mutate],
  );

  const memoizedSetBlock = useCallback(
    (i: number, block: (typeof blocks)[number]) => {
      if (!dashboard) return;
      const newBlocks = [...blocks.slice(0, i), block, ...blocks.slice(i + 1)];
      setBlocks(newBlocks);
      submitDashboard({
        method: "PUT",
        dashboardId: dashboard.id,
        data: {
          blocks: newBlocks,
        },
      });
    },
    [blocks, submitDashboard, dashboard],
  );

  if (!hasCommercialFeature("product-analytics-dashboards")) {
    return (
      <PremiumCallout
        id="product-analytics-single-dashboard"
        dismissible={false}
        commercialFeature="product-analytics-dashboards"
      >
        Use of Product Analytics Dashboards requires a paid plan
      </PremiumCallout>
    );
  }

  if (isLoading) {
    return <LoadingOverlay />;
  }

  if (error) {
    return <Callout status="error">An error occurred: {error.message}</Callout>;
  }

  if (!dashboard) {
    router.replace("/404");
    return null;
  }

  // Never published: only its owner can load it, and it is still being built.
  if (dashboard.isDraft) {
    return (
      <DashboardBuilderView
        key={dashboard.id}
        dashboard={dashboard}
        mutate={mutate}
      />
    );
  }

  return (
    <div className="container-fluid pagecontents">
      <PageHead
        breadcrumb={[
          {
            display: "Product Analytics",
            href: "/product-analytics/dashboards",
          },
          { display: dashboard.title },
        ]}
      />
      {showUpgradeModal && (
        <UpgradeModal
          close={() => setShowUpgradeModal(false)}
          source="product-analytics-single-dashboard"
          commercialFeature="product-analytics-dashboards"
        />
      )}
      <DashboardSnapshotProvider
        dashboard={dashboard}
        mutateDefinitions={mutate}
      >
        {isEditing && dashboard ? (
          <DashboardWorkspace
            experiment={null}
            dashboard={dashboard}
            submitDashboard={({ method, dashboardId, data }) =>
              submitDashboard({ method, dashboardId, data })
            }
            mutate={mutate}
            close={() => {
              setIsEditing(false);
              setInitialEditBlockIndex(null);
            }}
            isTabActive={true}
            initialEditBlockIndex={initialEditBlockIndex}
            onConsumeInitialEditBlockIndex={() =>
              setInitialEditBlockIndex(null)
            }
          />
        ) : (
          <DashboardEditor
            isTabActive
            id={dashboard.id}
            initialEditLevel={dashboard.editLevel}
            ownerId={dashboard.userId}
            initialShareLevel={dashboard.shareLevel}
            dashboardOwnerId={dashboard.userId}
            isGeneralDashboard={true}
            isEditing={false}
            title={dashboard.title}
            blocks={blocks}
            globalControls={globalControls}
            enableAutoUpdates={dashboard.enableAutoUpdates}
            setBlock={canEdit ? memoizedSetBlock : undefined}
            projects={dashboard.projects ? dashboard.projects : []}
            mutate={mutate}
            updateSchedule={dashboard.updateSchedule || undefined}
            nextUpdate={dashboard.nextUpdate}
            dashboardLastUpdated={dashboard.lastUpdated}
            setIsEditing={setIsEditing}
            enterEditModeForBlock={enterEditModeForBlock}
            onGlobalControlsChange={async (globalControls, controlBlocks) => {
              setGlobalControls(globalControls);
              if (controlBlocks) {
                setBlocks(controlBlocks);
              }
              await submitDashboard({
                method: "PUT",
                dashboardId: dashboard.id,
                data: {
                  globalControls,
                  ...(controlBlocks ? { blocks: controlBlocks } : {}),
                },
              });
            }}
            dashboardComparison={dashboardComparison}
            onDashboardComparisonChange={async (comparison) => {
              // Turning compare off has to persist `{ enabled: false }` rather
              // than `undefined`: the PUT body drops undefined keys, which the
              // model reads as "leave this field alone". `resolveBlockComparison`
              // treats a disabled comparison and an absent one identically.
              const next = comparison ?? { enabled: false };
              setDashboardComparison(next);
              await submitDashboard({
                method: "PUT",
                dashboardId: dashboard.id,
                data: { comparison: next },
              });
            }}
          />
        )}
      </DashboardSnapshotProvider>
    </div>
  );
}

export default withErrorBoundary(SingleDashboardPage, {
  fallback: <Callout status="error">Failed to load dashboard</Callout>,
});
