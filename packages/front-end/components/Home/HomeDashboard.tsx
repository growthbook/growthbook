import { ReactElement, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiArrowUpRight } from "react-icons/pi";
import { isProjectDefaultDashboard } from "shared/enterprise";
import { ago } from "shared/dates";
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
  const { dashboards } = useDashboards(false);
  // The one list of Projects this user can set a default for.
  const editable = projects.filter((p) =>
    permissionsUtil.canUpdateProject(p.id),
  );

  // Hidden while loading or on error too: nothing resolves yet, and a
  // skeleton for a block that may not show would shift the page.
  const shown = resolveHomeDashboard({
    dashboards,
    project: currentProject,
    pickId,
  });
  if (!shown) return null;

  const isProjectDefault =
    currentProject !== null && isProjectDefaultDashboard(currentProject, shown);
  const dateRange = shown.globalControls?.dateRange;

  return (
    <Frame px="0" py="0" mb="0" className={`${styles.card} ${styles.full}`}>
      <Flex
        align="center"
        wrap="wrap"
        gapX="3"
        gapY="2"
        className={styles.cardHeader}
      >
        <Heading as="h2" size="xs">
          Dashboard
        </Heading>
        <DashboardPicker
          dashboards={dashboards}
          project={currentProject}
          selected={shown}
          onPick={setPickId}
          onSetDefault={editable.length ? () => setSettingDefault(true) : null}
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
        <Box flexGrow="1" />
        <Text size="sm" color="text-low">
          Updated {ago(shown.lastUpdated ?? shown.dateUpdated)}
        </Text>
        <Link href={`/product-analytics/dashboards/${shown.id}`}>
          Open dashboard <PiArrowUpRight aria-hidden />
        </Link>
      </Flex>
      <Box p="3">
        {/* Keyed so each dashboard gets a fresh snapshot provider. */}
        <DashboardView key={shown.id} dashboard={shown} />
      </Box>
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
