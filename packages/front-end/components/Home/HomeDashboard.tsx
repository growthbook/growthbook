import { ReactElement, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiArrowUpRight } from "react-icons/pi";
import { isProjectDefaultDashboard } from "shared/enterprise";
import { ago, datetime } from "shared/dates";
import Badge from "@/ui/Badge";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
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
import { dashboardPickKey, resolveHomeDashboard } from "./dashboard";
import HomeCard from "./HomeCard";
import SetProjectDefaultModal from "./SetProjectDefaultModal";
import styles from "./Home.module.scss";

// The Dashboard block. index.tsx mounts it only with the commercial feature
// and keys it by org and Project, so a switch re-reads the Dashboard Pick.
// This is the only writer of the Pick.
export default function HomeDashboard({
  orgId,
}: {
  orgId: string;
}): ReactElement | null {
  const { project, projects, getProjectById } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const [settingDefault, setSettingDefault] = useState(false);
  const currentProject = project ? (getProjectById(project) ?? null) : null;
  const [pickId, setPickId] = useSessionStorage<string | null>(
    dashboardPickKey(orgId, project),
    null,
  );
  const { dashboards, loading, error, mutateDashboards } = useDashboards(false);
  // The one list of Projects this user can set a default for.
  const editable = projects.filter((p) =>
    permissionsUtil.canUpdateProject(p.id),
  );
  const onSetDefault = editable.length ? () => setSettingDefault(true) : null;

  // A failed background refresh keeps the dashboards it already has.
  if (loading || (error && !dashboards.length)) {
    // Show the wait or failure only when a dashboard is expected; otherwise
    // the block may not show at all, and a skeleton would shift the page.
    if (!pickId && !currentProject?.defaultDashboardId) return null;
    return (
      <Box className={styles.full}>
        <HomeCard
          title="Dashboard"
          skeletonRows={6}
          state={
            error
              ? { status: "error", retry: () => mutateDashboards() }
              : { status: "loading" }
          }
        >
          {() => null}
        </HomeCard>
      </Box>
    );
  }

  const shown = resolveHomeDashboard({
    dashboards,
    project: currentProject,
    pickId,
  });
  // Nothing resolves: Project editors get a slim header to pick or set a
  // default; everyone else sees no block.
  if (!shown && !onSetDefault) return null;

  const isProjectDefault =
    !!shown &&
    currentProject !== null &&
    isProjectDefaultDashboard(currentProject, shown);
  const dateRange = shown?.globalControls?.dateRange;

  return (
    <Frame px="0" py="0" mb="0" className={`${styles.card} ${styles.full}`}>
      <Flex
        align="center"
        wrap="wrap"
        gapX="3"
        gapY="2"
        className={`${styles.cardHeader} ${shown ? "" : styles.cardHeaderOnly}`}
      >
        <Heading as="h2" size="xs">
          Dashboard
        </Heading>
        <DashboardPicker
          dashboards={dashboards}
          project={currentProject}
          selected={shown}
          onPick={setPickId}
          onSetDefault={onSetDefault}
        />
        {isProjectDefault && currentProject ? (
          <Tooltip
            content={`Everyone in ${currentProject.name} sees this dashboard on Home.`}
          >
            <Badge label="Project default" color="violet" tabIndex={0} />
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
            <Link href={`/product-analytics/dashboards/${shown.id}`}>
              Open dashboard <PiArrowUpRight aria-hidden />
            </Link>
          </>
        ) : null}
      </Flex>
      {shown ? (
        <Box p="3">
          {/* Keyed so each dashboard gets a fresh snapshot provider. */}
          <DashboardView key={shown.id} dashboard={shown} />
        </Box>
      ) : null}
      {settingDefault ? (
        <SetProjectDefaultModal
          initialProjectId={project || null}
          editable={editable}
          dashboards={dashboards}
          onClose={() => setSettingDefault(false)}
          onSaved={(savedProjectId) => {
            // The new default shows, with its pill, instead of the pick.
            if (savedProjectId === project) setPickId(null);
          }}
        />
      ) : null}
    </Frame>
  );
}
