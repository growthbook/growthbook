import { ReactElement, useState } from "react";
import { Flex } from "@radix-ui/themes";
import {
  isDashboardEligibleAsProjectDefault,
  isProjectDefaultDashboard,
} from "shared/enterprise";
import Checkbox from "@/ui/Checkbox";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { Select, SelectItem } from "@/ui/Select";
import Text from "@/ui/Text";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useSetProjectDefaultDashboard } from "@/hooks/useSetProjectDefaultDashboard";
import { useDefinitions } from "@/services/DefinitionsContext";
import type { HomeDashboardItem } from "./dashboard";

// Sets a Project's default dashboard for everyone in it. Only Projects the
// user can update are offered; the server checks the same permission.
export default function SetProjectDefaultModal({
  initialProjectId,
  dashboards,
  onClose,
  onSaved,
}: {
  initialProjectId: string | null;
  dashboards: readonly HomeDashboardItem[];
  onClose: () => void;
  onSaved: (projectId: string) => void;
}): ReactElement {
  const { projects } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const setProjectDefaultDashboard = useSetProjectDefaultDashboard();
  const editable = projects.filter((p) =>
    permissionsUtil.canUpdateProject(p.id),
  );

  const currentDefaultId = (projectId: string) => {
    const p = editable.find((e) => e.id === projectId);
    return (
      (p && dashboards.find((d) => isProjectDefaultDashboard(p, d))?.id) ?? ""
    );
  };
  const [projectId, setProjectId] = useState(() =>
    editable.some((p) => p.id === initialProjectId)
      ? (initialProjectId ?? "")
      : (editable[0]?.id ?? ""),
  );
  const [dashboardId, setDashboardId] = useState(() =>
    currentDefaultId(projectId),
  );
  const [confirmed, setConfirmed] = useState(false);

  const project = editable.find((p) => p.id === projectId);
  const projectName = project?.name ?? "this Project";
  const defaultId = currentDefaultId(projectId);
  const defaultName = dashboards.find((d) => d.id === defaultId)?.title;
  const eligible = dashboards
    .filter((d) => isDashboardEligibleAsProjectDefault(d, projectId))
    .sort((a, b) => a.title.localeCompare(b.title));

  return (
    <ModalStandard
      open
      header="Set Project Default"
      subheader="Everyone in the Project sees this dashboard on Home unless they pick another one for their session. Change it only when the whole team should switch."
      trackingEventModalType="home-set-project-default-dashboard"
      cta={`Set for everyone in ${projectName}`}
      ctaEnabled={confirmed && !!dashboardId && dashboardId !== defaultId}
      submit={async () => {
        await setProjectDefaultDashboard(projectId, dashboardId);
        onSaved(projectId);
      }}
      close={onClose}
    >
      <Flex direction="column" gap="4">
        <Select
          label="Project"
          value={projectId}
          setValue={(id) => {
            setProjectId(id);
            setDashboardId(currentDefaultId(id));
            setConfirmed(false);
          }}
        >
          {editable.map((p) => (
            <SelectItem key={p.id} value={p.id}>
              {p.name}
            </SelectItem>
          ))}
        </Select>
        <Text color="text-mid">
          Current Project default: {defaultName ?? "None"}
        </Text>
        <Select
          label="Dashboard"
          value={dashboardId}
          setValue={setDashboardId}
          placeholder={
            eligible.length
              ? "Choose a dashboard"
              : "No published, shared dashboards in this Project"
          }
          disabled={!eligible.length}
        >
          {eligible.map((d) => (
            <SelectItem key={d.id} value={d.id}>
              {d.title}
            </SelectItem>
          ))}
        </Select>
        <Checkbox
          label={`I understand this changes Home for everyone in ${projectName}.`}
          value={confirmed}
          setValue={setConfirmed}
        />
      </Flex>
    </ModalStandard>
  );
}
