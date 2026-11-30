import {
  DashboardInterface,
  isDashboardEligibleAsProjectDefault,
  isProjectDefaultDashboard,
} from "shared/enterprise";
import { Box } from "@radix-ui/themes";
import { DropdownMenuItem, DropdownSubMenu } from "@/ui/DropdownMenu";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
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
  // them all; its Project settings pages handle that case instead.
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
      <DropdownMenuItem
        key={p.id}
        keepOpenWhileLoading
        // The item, not the name, takes focus in a menu, so the full name goes
        // on the item's tooltip.
        // shortcut: a character count guesses when 200px cuts the name; measure
        // the overflow if short names start showing tooltips they don't need.
        tooltip={p.name.length > 25 ? p.name : undefined}
        onClick={() =>
          setProjectDefaultDashboard(
            p.id,
            isCurrentDefault ? null : dashboard.id,
          )
        }
      >
        {isCurrentDefault ? "Remove as default for " : "Set as default for "}
        {/* Project names are free text; a long one would widen the menu. */}
        <Box
          as="span"
          display="inline-block"
          maxWidth="200px"
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            verticalAlign: "bottom",
          }}
        >
          {p.name}
        </Box>
      </DropdownMenuItem>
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
