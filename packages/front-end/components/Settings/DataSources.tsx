import React, { FC } from "react";
import { useRouter } from "next/router";
import { PiWarningFill } from "react-icons/pi";
import { Flex } from "@radix-ui/themes";
import { ago } from "shared/dates";
import { isProjectListValidForProject } from "shared/util";
import Link from "@/ui/Link";
import ProjectBadges from "@/components/ProjectBadges";
import { hasFileConfig } from "@/services/env";
import LoadingOverlay from "@/components/LoadingOverlay";
import { useDefinitions } from "@/services/DefinitionsContext";
import Tooltip from "@/ui/Tooltip";
import Text from "@/ui/Text";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import Callout from "@/ui/Callout";

const DataSources: FC = () => {
  const router = useRouter();

  const { datasources, project, error, ready } = useDefinitions();
  const filteredDatasources = project
    ? datasources.filter((ds) =>
        isProjectListValidForProject(ds.projects, project),
      )
    : datasources;

  if (error) {
    return <Callout status="error">{error}</Callout>;
  }
  if (!ready) {
    return <LoadingOverlay />;
  }

  return (
    <Table variant="list">
      <TableHeader>
        <TableRow>
          <TableColumnHeader style={{ width: "22%" }}>
            Display Name
          </TableColumnHeader>
          <TableColumnHeader>Description</TableColumnHeader>
          <TableColumnHeader style={{ width: "14%" }}>Type</TableColumnHeader>
          <TableColumnHeader style={{ width: "14%" }}>
            Projects
          </TableColumnHeader>
          {!hasFileConfig() && (
            <TableColumnHeader style={{ width: "14%" }}>
              Last Updated
            </TableColumnHeader>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {filteredDatasources.map((d) => (
          <TableRow
            key={d.id}
            align="start"
            style={{ cursor: "pointer" }}
            onClick={(e) => {
              if (
                e.target instanceof HTMLElement &&
                e.target.closest("a, button")
              ) {
                return;
              }
              if (e.metaKey || e.ctrlKey || e.shiftKey) {
                window.open(`/datasources/${d.id}`, "_blank");
                return;
              }
              router.push(`/datasources/${d.id}`);
            }}
          >
            <TableCell>
              <Flex align="center" gap="2">
                <Link href={`/datasources/${d.id}`} weight="medium">
                  {d.name}
                </Link>
                {d.decryptionError && (
                  <Tooltip content="Could not decrypt the connection settings for this data source. Open it for more info.">
                    <span style={{ display: "inline-flex" }}>
                      <PiWarningFill color="var(--red-11)" />
                    </span>
                  </Tooltip>
                )}
              </Flex>
            </TableCell>
            <TableCell>
              <Text color="text-mid">{d.description}</Text>
            </TableCell>
            <TableCell>{d.type}</TableCell>
            <TableCell>
              <ProjectBadges
                resourceType="data source"
                projectIds={d.projects?.length ? d.projects : undefined}
              />
            </TableCell>
            {!hasFileConfig() && (
              <TableCell>
                <Text color="text-mid">{ago(d.dateUpdated || "")}</Text>
              </TableCell>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
};

export default DataSources;
