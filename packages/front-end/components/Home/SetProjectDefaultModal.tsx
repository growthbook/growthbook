import { ReactElement, useState } from "react";
import { Flex } from "@radix-ui/themes";
import type { ProjectInterface } from "shared/types/project";
import {
  findProjectDefaultDashboard,
  isDashboardEligibleAsProjectDefault,
} from "shared/enterprise";
import Checkbox from "@/ui/Checkbox";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { Select, SelectItem } from "@/ui/Select";
import Text from "@/ui/Text";
import { useSetProjectDefaultDashboard } from "@/hooks/useSetProjectDefaultDashboard";
import { type HomeDashboardItem, compareDashboardTitles } from "./dashboard";

export default function SetProjectDefaultModal({
  initialProjectId,
  initialDashboardId,
  editable,
  dashboards,
  onClose,
  onSaved,
}: {
  initialProjectId: string | null;
  // Preselects a dashboard instead of the Project's current default.
  initialDashboardId: string | null;
  editable: Pick<ProjectInterface, "id" | "name" | "defaultDashboardId">[];
  dashboards: readonly HomeDashboardItem[];
  onClose: () => void;
  onSaved: (projectId: string) => void;
}): ReactElement {
  const setProjectDefaultDashboard = useSetProjectDefaultDashboard();

  const currentDefaultId = (projectId: string) => {
    const p = editable.find((e) => e.id === projectId);
    return (p && findProjectDefaultDashboard(p, dashboards)?.id) ?? "";
  };
  const [projectId, setProjectId] = useState(() =>
    editable.some((p) => p.id === initialProjectId)
      ? (initialProjectId ?? "")
      : (editable[0]?.id ?? ""),
  );
  const [dashboardId, setDashboardId] = useState(
    () => initialDashboardId ?? currentDefaultId(projectId),
  );
  const [confirmed, setConfirmed] = useState(false);

  const project = editable.find((p) => p.id === projectId);
  const projectName = project?.name ?? "this Project";
  const defaultId = currentDefaultId(projectId);
  const defaultName = dashboards.find((d) => d.id === defaultId)?.title;
  const eligible = dashboards
    .filter((d) => isDashboardEligibleAsProjectDefault(d, projectId))
    .sort(compareDashboardTitles);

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
