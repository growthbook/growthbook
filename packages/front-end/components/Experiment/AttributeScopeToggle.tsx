import clsx from "clsx";
import { PiFunnel } from "react-icons/pi";
import { getAttributeProjectMatch } from "shared/util";
import FieldIndicator from "@/ui/FieldIndicator";
import { useDefinitions } from "@/services/DefinitionsContext";
import useOrgSettings from "@/hooks/useOrgSettings";

export default function AttributeScopeToggle({
  allProjects,
  setAllProjects,
  scopeProjects,
}: {
  allProjects: boolean;
  setAllProjects: (v: boolean) => void;
  scopeProjects?: string[] | null;
}) {
  const { getProjectById } = useDefinitions();
  const match = getAttributeProjectMatch(useOrgSettings());

  const scopeNames = (scopeProjects ?? []).map(
    (id) => getProjectById(id)?.name || id,
  );
  const scopeLabel = allProjects
    ? "All Projects"
    : scopeNames.join(", ") || "the current project scope";
  const scopePrefix = allProjects
    ? ""
    : scopeNames.length > 1
      ? "Projects: "
      : "Project: ";
  const lead =
    !allProjects && scopeNames.length > 1 && match === "all"
      ? "Showing attributes available in all of these"
      : "Showing attributes for";

  return (
    <FieldIndicator
      label={`${lead} ${scopePrefix}${scopeLabel}`}
      tooltip={
        <>
          {lead} {scopePrefix}
          <strong>{scopeLabel}</strong>
        </>
      }
      onClick={() => setAllProjects(!allProjects)}
      className={clsx("gb-select__toggle", {
        "gb-select__toggle--on": !allProjects,
      })}
      aria-pressed={!allProjects}
    >
      <PiFunnel />
    </FieldIndicator>
  );
}
