import { useRouter } from "next/router";
import { date, datetime } from "shared/dates";
import { useGrowthBook } from "@growthbook/growthbook-react";
import { truncateString } from "shared/util";
import { Box, Flex } from "@radix-ui/themes";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import LinkButton from "@/ui/LinkButton";
import Link from "@/ui/Link";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import TextField from "@/ui/TextField";
import Tooltip from "@/ui/Tooltip";
import PageHead from "@/components/Layout/PageHead";
import LoadingOverlay from "@/components/LoadingOverlay";
import EmptyState from "@/components/EmptyState";
import Owner from "@/components/Avatar/Owner";
import ProjectBadges from "@/components/ProjectBadges";
import PopulationSearchFilters from "@/components/Search/PopulationSearchFilters";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import { useAddComputedFields, useSearch } from "@/services/search";
import { usePopulations, useRefreshPopulations } from "@/hooks/usePopulations";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import PopulationMoreMenu from "@/components/Populations/PopulationMoreMenu";
import { getPopulationSourceLabel } from "@/components/Populations/populationUtils";
import { ROW_MENU_COLUMN_WIDTH } from "@/ui/DropdownMenu";
import Custom404 from "@/pages/404";

const CREATE_POPULATION_DOCS =
  "https://docs.growthbook.io/api/Populations/operation/createPopulation";

export default function PopulationsPage() {
  const router = useRouter();
  const gb = useGrowthBook();
  const populationsEnabled = !!gb?.isOn("populations");
  const { project, projects, getDatasourceById, getProjectById } =
    useDefinitions();
  const { getOwnerDisplay } = useUser();
  const { populations, loading, error, mutate } = usePopulations(project, {
    enabled: populationsEnabled,
  });
  const refreshPopulations = useRefreshPopulations();
  const permissionsUtil = usePermissionsUtil();
  const canCreate = permissionsUtil.canViewCreatePopulation(project, projects);
  const addPopulationButton = (
    <Tooltip
      content={
        project
          ? "You don't have permission to create Populations in this Project"
          : "You don't have permission to create Populations"
      }
      enabled={!canCreate}
    >
      {/* A disabled button gets no hover events, so the span triggers the tooltip. */}
      <span tabIndex={!canCreate ? 0 : undefined}>
        <Button
          disabled={!canCreate}
          onClick={() => router.push("/populations/new")}
        >
          Add Population
        </Button>
      </span>
    </Tooltip>
  );
  const populationsWithLabels = useAddComputedFields(
    populations,
    (p) => ({
      ...p,
      identifierLabel: p.userIdTypes.join(", "),
      sourceLabel: getPopulationSourceLabel(p) ?? "",
      datasourceName: getDatasourceById(p.datasource)?.name || p.datasource,
      ownerName: getOwnerDisplay(p.owner),
      projectNames: p.projects.map((id) => getProjectById(id)?.name || id),
    }),
    [getDatasourceById, getOwnerDisplay, getProjectById],
  );

  const {
    items,
    searchInputProps,
    isFiltered,
    syntaxFilters,
    setSearchValue,
    clear,
    SortableTableColumnHeader,
  } = useSearch({
    items: populationsWithLabels,
    defaultSortField: "name",
    localStorageKey: "populations",
    searchFields: [
      "name^3",
      "description",
      "identifierLabel",
      "sourceLabel",
      "ownerName",
      "datasourceName",
    ],
    updateSearchQueryOnChange: true,
    searchTermFilters: {
      has: (item) => (item.projects.length ? ["project", "projects"] : []),
      created: (item) => new Date(item.dateCreated),
      updated: (item) => new Date(item.dateUpdated),
      name: (item) => item.name,
      description: (item) => item.description,
      id: (item) => item.id,
      owner: (item) => [item.owner, item.ownerName],
      datasource: (item) => [item.datasource, item.datasourceName],
      // An empty list means the Population is in every Project, matching how
      // ProjectBadges shows it as "All Projects".
      project: (item) => {
        const ids = item.projects.length
          ? item.projects
          : projects.map((p) => p.id);
        return [...ids, ...ids.map((id) => getProjectById(id)?.name || id)];
      },
      identifier: (item) => item.userIdTypes,
      source: (item) => item.sourceLabel,
    },
  });

  if (!populationsEnabled) {
    return <Custom404 />;
  }
  if (loading) {
    return <LoadingOverlay />;
  }

  return (
    <Box className="pagecontents" style={{ margin: "0 auto" }}>
      <PageHead breadcrumb={[{ display: "Populations" }]} />
      <Flex justify="between" align="start" gap="3" mb="4">
        <Box>
          <Heading as="h1" size="xl" mb="1">
            Populations
          </Heading>
          <Box style={{ maxWidth: 640 }}>
            <Text color="text-mid">
              Groups of users defined by the rows they have in your fact tables
              or by the experiments they were exposed to. Use them to filter and
              compare charts in Product Analytics. Membership is recalculated
              each time a Population refreshes.
            </Text>
          </Box>
        </Box>
        {populations.length > 0 && addPopulationButton}
      </Flex>

      {error ? (
        <Callout
          status="error"
          action={
            <Button
              color="inherit"
              onClick={async () => {
                await mutate();
              }}
            >
              Retry
            </Button>
          }
        >
          {error.message}
        </Callout>
      ) : !populations.length ? (
        <EmptyState
          title="No Populations yet"
          description="Define a group of users by the rows they have in your fact tables or by the experiments they were exposed to."
          leftButton={
            <LinkButton
              href={CREATE_POPULATION_DOCS}
              variant="outline"
              external
            >
              View the API docs
            </LinkButton>
          }
          rightButton={addPopulationButton}
        />
      ) : (
        <>
          <Flex justify="between" mb="3" gap="3" align="center" wrap="wrap">
            <Box width={{ initial: "100%", sm: "40%" }}>
              <TextField
                type="search"
                placeholder="Search..."
                aria-label="Search Populations"
                {...searchInputProps}
              />
            </Box>
            <PopulationSearchFilters
              populations={populations}
              searchInputProps={searchInputProps}
              setSearchValue={setSearchValue}
              syntaxFilters={syntaxFilters}
            />
          </Flex>

          <Table variant="list" stickyHeader roundedCorners className="appbox">
            <TableHeader>
              <TableRow>
                <SortableTableColumnHeader field="name">
                  Name
                </SortableTableColumnHeader>
                <SortableTableColumnHeader field="datasourceName">
                  Data Source
                </SortableTableColumnHeader>
                <SortableTableColumnHeader field="sourceLabel">
                  Source
                </SortableTableColumnHeader>
                <TableColumnHeader>Projects</TableColumnHeader>
                <SortableTableColumnHeader field="identifierLabel">
                  Identifier Types
                </SortableTableColumnHeader>
                <SortableTableColumnHeader field="dateUpdated">
                  Last Updated
                </SortableTableColumnHeader>
                <SortableTableColumnHeader field="ownerName">
                  Owner
                </SortableTableColumnHeader>
                <TableColumnHeader width={`${ROW_MENU_COLUMN_WIDTH}px`} />
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((p) => {
                const href = `/populations/${p.id}`;
                return (
                  <TableRow
                    key={p.id}
                    className="cursor-pointer"
                    onClick={(e) => {
                      if (
                        e.target instanceof HTMLElement &&
                        e.target.closest("a, button, [role=menu]")
                      ) {
                        return;
                      }
                      if (
                        e.metaKey ||
                        e.ctrlKey ||
                        e.shiftKey ||
                        e.button === 1
                      ) {
                        window.open(href, "_blank");
                        return;
                      }
                      e.preventDefault();
                      router.push(href);
                    }}
                  >
                    <TableCell>
                      <Flex direction="column">
                        <Link href={href} weight="medium">
                          {p.name}
                        </Link>
                        {p.description && (
                          <Text size="sm" color="text-low">
                            {truncateString(p.description, 80)}
                          </Text>
                        )}
                      </Flex>
                    </TableCell>
                    <TableCell>{p.datasourceName}</TableCell>
                    <TableCell>{p.sourceLabel}</TableCell>
                    <TableCell>
                      <ProjectBadges
                        resourceType="population"
                        projectIds={
                          p.projects.length > 0 ? p.projects : undefined
                        }
                      />
                    </TableCell>
                    <TableCell>
                      <Flex gap="1" wrap="wrap">
                        {p.userIdTypes.map((t) => (
                          <Badge
                            key={t}
                            label={t}
                            color="gray"
                            variant="solid"
                          />
                        ))}
                      </Flex>
                    </TableCell>
                    <TableCell title={datetime(p.dateUpdated)}>
                      {date(p.dateUpdated)}
                    </TableCell>
                    <TableCell>
                      <Owner ownerId={p.owner} />
                    </TableCell>
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <PopulationMoreMenu
                        inTable
                        population={p}
                        onDuplicated={() => refreshPopulations()}
                        onDeleted={() => refreshPopulations()}
                      />
                    </TableCell>
                  </TableRow>
                );
              })}
              {!items.length && isFiltered && (
                <TableRow>
                  <TableCell colSpan={8} style={{ textAlign: "center" }}>
                    No matching Populations.{" "}
                    <Link onClick={() => clear()}>Clear search field</Link>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </>
      )}
    </Box>
  );
}
