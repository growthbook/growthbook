import { ReactElement, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiArrowUpRight, PiDatabase } from "react-icons/pi";
import { isProjectDefaultDashboard } from "shared/enterprise";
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
import { useSetProjectDefaultDashboard } from "@/hooks/useSetProjectDefaultDashboard";
import { useDefinitions } from "@/services/DefinitionsContext";
import DashboardPicker from "./DashboardPicker";
import { dashboardPickKey, resolveHomeDashboard } from "./dashboard";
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
  const [settingDefault, setSettingDefault] = useState(false);
  const currentProject = project ? (getProjectById(project) ?? null) : null;
  const [pickId, setPickId] = useSessionStorage<string | null>(pickKey, null);
  const { dashboards, loading, error, mutateDashboards } = useDashboards(false);
  const editable = projects.filter((p) =>
    permissionsUtil.canUpdateProject(p.id),
  );
  const onSetDefault = editable.length ? () => setSettingDefault(true) : null;
  const setProjectDefaultDashboard = useSetProjectDefaultDashboard();
  const onSetAsDefault =
    currentProject && permissionsUtil.canUpdateProject(currentProject.id)
      ? async (dashboardId: string) => {
          await setProjectDefaultDashboard(currentProject.id, dashboardId);
          setPickId(null);
        }
      : null;

  const failed = !!error && !dashboards.length;
  const settled = !loading && !failed;
  const resolved = settled
    ? resolveHomeDashboard({ dashboards, project: currentProject, pickId })
    : null;
  const shown = resolved?.dashboard ?? null;
  // The card shows a dashboard that resolves, or a header for Project
  // editors. Until dashboards load, a pick or a Project default stands in for
  // "resolves".
  const mayShowDashboard = settled
    ? shown !== null
    : !!(pickId || currentProject?.defaultDashboardId);
  if (!mayShowDashboard && !onSetDefault) return null;

  const isProjectDefault =
    !!shown &&
    currentProject !== null &&
    isProjectDefaultDashboard(currentProject, shown);
  const projectNames = !shown
    ? []
    : shown.projects?.length
      ? shown.projects
          .map((id) => getProjectById(id)?.name ?? "")
          .filter(Boolean)
      : ["All Projects"];
  const dateRange = shown?.globalControls?.dateRange;
  const state: Loadable<null> = loading
    ? { status: "loading" }
    : failed
      ? { status: "error", retry: () => mutateDashboards() }
      : { status: "ready", data: null };

  return (
    <Box className={styles.full}>
      <HomeCard
        title="Dashboard"
        skeletonRows={6}
        state={state}
        actions={() => (
          <>
            <DashboardPicker
              dashboards={dashboards}
              project={currentProject}
              projects={projects}
              selected={shown}
              source={resolved?.source ?? null}
              onPick={setPickId}
              onClearPick={() => setPickId(null)}
              onSetDefault={onSetDefault}
              onSetAsDefault={onSetAsDefault}
            />
            {projectNames.length ? (
              <Flex align="center" gap="2" wrap="wrap">
                {projectNames.map((name) => (
                  <Badge key={name} label={name} color="gray" radius="full" />
                ))}
              </Flex>
            ) : null}
            {isProjectDefault && currentProject ? (
              <Tooltip
                content={`Everyone in ${currentProject.name} sees this dashboard on Home.`}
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
            {shown ? (
              <>
                <Box flexGrow="1" />
                <Flex align="center" gap="1">
                  <PiDatabase aria-hidden className={styles.metaIcon} />
                  <Text size="sm" color="text-low">
                    Updated{" "}
                    <Tooltip
                      content={datetime(shown.lastUpdated ?? shown.dateUpdated)}
                    >
                      <span tabIndex={0}>
                        {ago(shown.lastUpdated ?? shown.dateUpdated)}
                      </span>
                    </Tooltip>
                  </Text>
                </Flex>
                <Link href={`/product-analytics/dashboards/${shown.id}`}>
                  <Flex as="span" align="center" gap="1">
                    Open dashboard
                    <PiArrowUpRight aria-hidden />
                  </Flex>
                </Link>
              </>
            ) : null}
          </>
        )}
      >
        {() =>
          shown ? (
            <Box p="3">
              <DashboardView dashboard={shown} />
            </Box>
          ) : null
        }
      </HomeCard>
      {settingDefault ? (
        <SetProjectDefaultModal
          initialProjectId={project || null}
          editable={editable}
          dashboards={dashboards}
          onClose={() => setSettingDefault(false)}
          onSaved={(savedProjectId) => {
            if (savedProjectId === project) setPickId(null);
          }}
        />
      ) : null}
    </Box>
  );
}
