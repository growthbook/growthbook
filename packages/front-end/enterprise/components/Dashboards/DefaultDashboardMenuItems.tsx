import {
  DashboardInterface,
  isDashboardEligibleAsProjectDefault,
  isProjectDefaultDashboard,
} from "shared/enterprise";
import { useRef } from "react";
import { DropdownMenuItem, DropdownSubMenu } from "@/ui/DropdownMenu";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useIsOverflowingX } from "@/hooks/useIsOverflowing";
import { useSetProjectDefaultDashboard } from "@/hooks/useSetProjectDefaultDashboard";

export default function DefaultDashboardMenuItems({
  dashboard,
}: {
  dashboard: DashboardInterface;
}) {
  const { project, projects } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const setProjectDefaultDashboard = useSetProjectDefaultDashboard();

  // With no Project selected, a dashboard open to every Project would list
  // them all. Selecting a Project, or Home's dashboard picker, covers it.
  if (!project && !dashboard.projects?.length) return null;

  // Setting a Project's default needs permission on that Project, not on the
  // dashboard. With a Project selected, only that one is offered.
  const eligibleProjects = projects.filter(
    (p) =>
      (!project || p.id === project) &&
      isDashboardEligibleAsProjectDefault(dashboard, p.id) &&
      permissionsUtil.canUpdateProject(p.id),
  );
  if (eligibleProjects.length === 0) return null;

  const items = eligibleProjects.map((p) => {
    const isCurrentDefault = isProjectDefaultDashboard(p, dashboard);
    return (
      <ProjectDefaultMenuItem
        key={p.id}
        projectName={p.name}
        isCurrentDefault={isCurrentDefault}
        onClick={() =>
          setProjectDefaultDashboard(
            p.id,
            isCurrentDefault ? null : dashboard.id,
          )
        }
      />
    );
  });

  if (items.length === 1) return items[0];

  return (
    <DropdownSubMenu
      trigger={
        eligibleProjects.some((p) => isProjectDefaultDashboard(p, dashboard))
          ? "Manage default dashboard"
          : "Set as default dashboard"
      }
    >
      {items}
    </DropdownSubMenu>
  );
}

function ProjectDefaultMenuItem({
  projectName,
  isCurrentDefault,
  onClick,
}: {
  projectName: string;
  isCurrentDefault: boolean;
  onClick: () => Promise<void>;
}) {
  const nameRef = useRef<HTMLSpanElement>(null);
  const truncated = useIsOverflowingX(nameRef, true, projectName);
  return (
    <DropdownMenuItem
      keepOpenWhileLoading
      // The item, not the name, takes focus in a menu, so a cut-off name goes
      // on the item's tooltip.
      tooltip={truncated ? projectName : undefined}
      onClick={onClick}
    >
      {isCurrentDefault ? "Remove as default for " : "Set as default for "}
      {/* Project names are free text; a long one would widen the menu. */}
      <span
        ref={nameRef}
        style={{
          display: "inline-block",
          maxWidth: 200,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          verticalAlign: "bottom",
        }}
      >
        {projectName}
      </span>
    </DropdownMenuItem>
  );
}
