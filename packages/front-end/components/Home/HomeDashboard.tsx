import { ReactElement, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiArrowUpRight, PiDatabase } from "react-icons/pi";
import {
  type DashboardInterface,
  isProjectDefaultDashboard,
} from "shared/enterprise";
import type { ProjectInterface } from "shared/types/project";
import { ago, datetime } from "shared/dates";
import Badge from "@/ui/Badge";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import DashboardView from "@/enterprise/components/Dashboards/DashboardView";
import { formatExplorationDateRange } from "@/enterprise/components/ProductAnalytics/dateRangeLabels";
import { useDashboards } from "@/hooks/useDashboards";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useSessionStorage } from "@/hooks/useSessionStorage";
import { useDefinitions } from "@/services/DefinitionsContext";
import DashboardPicker from "./DashboardPicker";
import {
  dashboardPickKey,
  type ResolvedHomeDashboard,
  resolveHomeDashboard,
} from "./dashboard";
import HomeCard, { type Loadable } from "./HomeCard";
import SetProjectDefaultModal from "./SetProjectDefaultModal";
import styles from "./Home.module.scss";

export default function HomeDashboard({
  orgId,
}: {
  orgId: string;
}): ReactElement | null {
  const { project } = useDefinitions();
  const pickKey = dashboardPickKey(orgId, project);
  return <PickedDashboard key={pickKey} pickKey={pickKey} />;
}

function PickedDashboard({
  pickKey,
}: {
  pickKey: string;
}): ReactElement | null {
  const { project, projects, getProjectById } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  // The dialog's preselected dashboard, or null while it is closed.
  const [settingDefault, setSettingDefault] = useState<{
    dashboardId: string | null;
  } | null>(null);
  const currentProject = project ? (getProjectById(project) ?? null) : null;
  const [pickId, setPickId] = useSessionStorage<string | null>(pickKey, null);
  const { dashboards, loading, error, mutateDashboards } = useDashboards(false);
  const editable = projects.filter((p) =>
    permissionsUtil.canUpdateProject(p.id),
  );
  const onSetDefault = editable.length
    ? (dashboardId: string | null) => setSettingDefault({ dashboardId })
    : null;

  const state: Loadable<ResolvedHomeDashboard<DashboardInterface> | null> =
    loading
      ? { status: "loading" }
      : error && !dashboards.length
        ? { status: "error", retry: () => mutateDashboards() }
        : {
            status: "ready",
            data: resolveHomeDashboard({
              dashboards,
              project: currentProject,
              pickId,
            }),
          };
  // The card shows a dashboard that resolves, or a header for Project
  // editors. Until dashboards load, a pick or a Project default stands in for
  // "resolves".
  const expectsDashboard =
    state.status === "ready"
      ? state.data !== null
      : !!(pickId || currentProject?.defaultDashboardId);
  if (!expectsDashboard && !onSetDefault) return null;

  return (
    <Box className={styles.full}>
      <HomeCard
        title="Dashboard"
        skeletonRows={6}
        state={state}
        actions={(resolved) => (
          <>
            <DashboardPicker
              dashboards={dashboards}
              project={currentProject}
              projects={projects}
              selected={resolved?.dashboard ?? null}
              source={resolved?.source ?? null}
              onPick={setPickId}
              onClearPick={() => setPickId(null)}
              onSetDefault={onSetDefault}
            />
            {resolved ? (
              <DashboardHeaderMeta
                dashboard={resolved.dashboard}
                project={currentProject}
              />
            ) : null}
          </>
        )}
      >
        {(resolved) =>
          resolved ? (
            <Box p="3">
              <DashboardView dashboard={resolved.dashboard} />
            </Box>
          ) : null
        }
      </HomeCard>
      {settingDefault ? (
        <SetProjectDefaultModal
          initialProjectId={project || null}
          initialDashboardId={settingDefault.dashboardId}
          editable={editable}
          dashboards={dashboards}
          onClose={() => setSettingDefault(null)}
          onSaved={(savedProjectId) => {
            if (savedProjectId === project) setPickId(null);
          }}
        />
      ) : null}
    </Box>
  );
}

// The shown dashboard's Projects, default badge, date range, and freshness.
function DashboardHeaderMeta({
  dashboard,
  project,
}: {
  dashboard: DashboardInterface;
  project: ProjectInterface | null;
}): ReactElement {
  const { getProjectById } = useDefinitions();
  const projectNames = dashboard.projects?.length
    ? dashboard.projects
        .map((id) => getProjectById(id)?.name ?? "")
        .filter(Boolean)
    : ["All Projects"];
  const isProjectDefault =
    project !== null && isProjectDefaultDashboard(project, dashboard);
  const dateRange = dashboard.globalControls?.dateRange;
  const updated = dashboard.lastUpdated ?? dashboard.dateUpdated;

  return (
    <>
      {projectNames.length ? (
        <Flex align="center" gap="2" wrap="wrap">
          {projectNames.map((name) => (
            <Badge key={name} label={name} color="gray" radius="full" />
          ))}
        </Flex>
      ) : null}
      {isProjectDefault ? (
        <Tooltip
          content={`Everyone in ${project.name} sees this dashboard on Home.`}
        >
          <Badge
            label="Project default"
            color="violet"
            radius="full"
            tabIndex={0}
          />
        </Tooltip>
      ) : null}
      {dateRange ? (
        <Text size="sm" color="text-low">
          {formatExplorationDateRange(dateRange)}
        </Text>
      ) : null}
      <Box flexGrow="1" />
      <Flex align="center" gap="1">
        <PiDatabase aria-hidden className={styles.metaIcon} />
        <Text size="sm" color="text-low">
          Updated{" "}
          <Tooltip content={datetime(updated)}>
            <span tabIndex={0}>{ago(updated)}</span>
          </Tooltip>
        </Text>
      </Flex>
      <Link href={`/product-analytics/dashboards/${dashboard.id}`}>
        <Flex as="span" align="center" gap="1">
          Open dashboard
          <PiArrowUpRight aria-hidden />
        </Flex>
      </Link>
    </>
  );
}
