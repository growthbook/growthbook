import { canCreateInSelectedScope } from "shared/permissions";
import React, { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/router";
import { date, datetime } from "shared/dates";
import { Box, Flex } from "@radix-ui/themes";
import { ConstantWithoutValue } from "shared/types/constant";
import { isProjectListValidForProject, truncateString } from "shared/util";
import WatchToggle from "@/components/Notifications/WatchToggle";
import { useWatching } from "@/services/WatchProvider";
import ListPageTitle from "@/components/Layout/ListPageTitle";
import LoadingOverlay from "@/components/LoadingOverlay";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import Field from "@/components/Forms/Field";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import Button from "@/ui/Button";
import LinkButton from "@/ui/LinkButton";
import Link from "@/ui/Link";
import Badge from "@/ui/Badge";
import Text from "@/ui/Text";
import EmptyState from "@/components/EmptyState";
import ProjectBadges from "@/components/ProjectBadges";
import { useAddComputedFields, useSearch } from "@/services/search";
import Table, {
  TableHeader,
  TableBody,
  TableRow,
  TableColumnHeader,
  TableCell,
} from "@/ui/Table";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/ui/Tabs";
import { useConstantDraftStates } from "@/hooks/useConstantDraftStates";
import { useOpenRevisionCount } from "@/hooks/useRevisions";
import ConstantModal from "@/components/Constants/ConstantModal";
import ConstantReviews from "@/components/Constants/ConstantReviews";
import SearchFilterRow from "@/components/Search/SearchFilterRow";
import ConstantSearchFilters from "@/components/Search/ConstantSearchFilters";

const TYPE_LABEL: Record<ConstantWithoutValue["type"], string> = {
  string: "String",
  json: "JSON",
};

const VALID_TABS = ["all", "drafts"] as const;
type ConstantsTab = (typeof VALID_TABS)[number];

function isConstantsTab(value: string): value is ConstantsTab {
  return (VALID_TABS as readonly string[]).includes(value);
}

export default function ConstantsPage(): React.ReactElement {
  const router = useRouter();
  const {
    ready,
    project,
    projects,
    _constantsIncludingArchived: allConstants,
  } = useDefinitions();
  const { getOwnerDisplay } = useUser();
  const permissionsUtil = usePermissionsUtil();

  // Rows navigate to the detail page; the modal is create-only.
  const [modalOpen, setModalOpen] = useState(false);
  // Archived constants are hidden by default; surfaced via the `is:archived`
  // search facet (mirrors the saved-groups list).
  const [showArchived, setShowArchived] = useState(false);

  // Tabs (All Constants | Drafts) persist via the URL hash, mirroring the
  // saved-groups list page.
  const getInitialTab = (): ConstantsTab => {
    if (typeof window !== "undefined") {
      const hash = window.location.hash.slice(1);
      if (isConstantsTab(hash)) return hash;
    }
    return "all";
  };
  const [activeTab, setActiveTab] = useState<ConstantsTab>(getInitialTab);

  useEffect(() => {
    const onHashChange = () => {
      const hash = window.location.hash.slice(1);
      if (isConstantsTab(hash)) setActiveTab(hash);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const { count: openReviewsCount } = useOpenRevisionCount("constant");

  // Source from the archived-inclusive list so the `is:archived` facet can
  // actually surface archived constants (the default view still hides them via
  // `filterResults` below).
  const visibleConstants = useMemo(
    () =>
      allConstants.filter((c) =>
        isProjectListValidForProject(c.project ? [c.project] : [], project),
      ),
    [allConstants, project],
  );

  const constantItems = useAddComputedFields(
    visibleConstants,
    (c) => ({
      ownerName: getOwnerDisplay(c.owner) || "",
      typeLabel: TYPE_LABEL[c.type],
      projectNames: c.project
        ? [projects.find((p) => p.id === c.project)?.name ?? c.project]
        : [],
    }),
    [getOwnerDisplay, projects],
  );

  const draftHook = useConstantDraftStates();
  const { isWatching } = useWatching();

  const {
    items,
    searchInputProps,
    isFiltered,
    SortableTableColumnHeader,
    syntaxFilters,
    setSearchValue,
    pagination,
  } = useSearch({
    items: constantItems,
    searchFields: ["name^3", "key^2", "description^2", "ownerName"],
    localStorageKey: "constants",
    defaultSortField: "dateUpdated",
    defaultSortDir: -1,
    pageSize: 50,
    updateSearchQueryOnChange: true,
    filterResults: !showArchived
      ? (items) => items.filter((c) => !c.archived)
      : undefined,
    // The `has:draft` filter reads async-loaded draft states; declare the dep so
    // results recompute when they arrive (even when `filterResults` is stable).
    searchTermFilterDeps: [draftHook.draftStates, isWatching],
    searchTermFilters: {
      is: (item) => {
        const is: string[] = [];
        if (item.archived) is.push("archived");
        if (isWatching("constant", item.id)) is.push("watched");
        return is;
      },
      has: (item) => {
        const has: string[] = [];
        if (draftHook.draftStates[item.id]) has.push("draft", "drafts");
        return has;
      },
      type: (item) => item.type,
      owner: (item) => item.ownerName,
      project: (item) => [
        ...(item.project ? [item.project] : []),
        ...item.projectNames,
      ],
    },
  });

  // Sync showArchived from the `is:archived` syntax filter.
  useEffect(() => {
    setShowArchived(
      syntaxFilters.some(
        (f) => f.field === "is" && f.values.includes("archived"),
      ),
    );
  }, [syntaxFilters]);

  const hasDraftFilter = syntaxFilters.some(
    (f) => f.field === "has" && f.values.includes("draft"),
  );

  useEffect(() => {
    if (hasDraftFilter) draftHook.fetchAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasDraftFilter]);

  // Project-scoped: the archived facet/badge must reflect the constants in scope
  // for the current project, not the org-wide list.
  const hasArchived = visibleConstants.some((c) => c.archived);
  const allTabCount = (
    showArchived
      ? visibleConstants
      : visibleConstants.filter((c) => !c.archived)
  ).length;

  if (!ready) {
    return <LoadingOverlay />;
  }

  const canAdd = canCreateInSelectedScope({
    project,
    projectIds: projects.map((p) => p.id),
    canCreateIn: (p) => permissionsUtil.canCreateConstant({ project: p }),
  });
  // Include archived so an org with only archived constants still gets the list
  // (and its `is:archived` facet) rather than the empty state.
  const hasConstants = allConstants.length > 0;

  const addButton = (
    <Button disabled={!canAdd} onClick={() => setModalOpen(true)}>
      Add Constant
    </Button>
  );

  return (
    <>
      <Box className="contents container-fluid pagecontents" mb="3" mt="2">
        <ListPageTitle
          size="2xl"
          mt="2"
          mb="3"
          actions={hasConstants && canAdd && addButton}
        >
          Constants
        </ListPageTitle>
        <Text as="p" mb="3" color="text-mid">
          Define a value once and reference it across your Feature Flags. Change
          it in one place and every consumer updates.
        </Text>

        {!hasConstants ? (
          <EmptyState
            title="Reusable values for your Configs"
            description="Define a value once and reference it from Feature Flags with {{ @const:key }}. Change it in one place and every consumer updates."
            leftButton={
              <LinkButton
                href="https://docs.growthbook.io/features/constants"
                variant="outline"
                external={true}
              >
                View docs
              </LinkButton>
            }
            rightButton={canAdd ? addButton : null}
          />
        ) : (
          <Tabs
            value={activeTab}
            onValueChange={(newTab) => {
              if (!isConstantsTab(newTab)) return;
              setActiveTab(newTab);
              router.replace(
                { pathname: router.pathname, hash: `#${newTab}` },
                undefined,
                { shallow: true },
              );
            }}
          >
            <TabsList narrowSize="sm">
              <TabsTrigger value="all">
                All Constants
                <span className="ml-2 round-text-background text-main">
                  {allTabCount}
                </span>
              </TabsTrigger>
              <TabsTrigger value="drafts">
                Drafts
                <span className="ml-2 round-text-background text-main">
                  {openReviewsCount}
                </span>
              </TabsTrigger>
            </TabsList>

            <TabsContent value="all">
              <Box mt="4">
                <SearchFilterRow
                  mb="3"
                  search={
                    <Field
                      placeholder="Search..."
                      type="search"
                      {...searchInputProps}
                    />
                  }
                  filters={
                    <ConstantSearchFilters
                      searchInputProps={searchInputProps}
                      syntaxFilters={syntaxFilters}
                      setSearchValue={setSearchValue}
                      constants={items}
                      hasArchived={hasArchived}
                    />
                  }
                />
                <Table variant="list" stickyHeader roundedCorners>
                  <TableHeader>
                    <TableRow>
                      <SortableTableColumnHeader field="name">
                        Name
                      </SortableTableColumnHeader>
                      <SortableTableColumnHeader field="key">
                        Key
                      </SortableTableColumnHeader>
                      <TableColumnHeader>Project</TableColumnHeader>
                      <SortableTableColumnHeader field="typeLabel">
                        Type
                      </SortableTableColumnHeader>
                      <TableColumnHeader style={{ width: "25%" }}>
                        Description
                      </TableColumnHeader>
                      <SortableTableColumnHeader field="dateUpdated">
                        Last Modified
                      </SortableTableColumnHeader>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((c) => {
                      return (
                        <TableRow
                          key={c.id}
                          style={{
                            color: c.archived ? "var(--gray-11)" : undefined,
                          }}
                        >
                          <TableCell style={{ padding: "var(--space-0)" }}>
                            <Flex align="center" gap="2">
                              <Link
                                color="dark"
                                style={{
                                  display: "block",
                                  padding: "var(--space-3)",
                                }}
                                href={`/constants/${c.key}`}
                              >
                                {c.name}
                              </Link>
                              <WatchToggle
                                type="constant"
                                id={c.id}
                                name={c.name}
                              />
                              {c.archived && (
                                <Badge label="Archived" color="gray" />
                              )}
                            </Flex>
                          </TableCell>
                          <TableCell>{c.key}</TableCell>
                          <TableCell>
                            {c.project ? (
                              <ProjectBadges
                                resourceType="constant"
                                projectIds={[c.project]}
                              />
                            ) : null}
                          </TableCell>
                          <TableCell>{c.typeLabel}</TableCell>
                          <TableCell>
                            {truncateString(c.description || "", 80)}
                          </TableCell>
                          <TableCell title={datetime(c.dateUpdated)}>
                            {date(c.dateUpdated)}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                    {items.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={6} style={{ textAlign: "center" }}>
                          {isFiltered
                            ? "No Constants match the current filter."
                            : "No Constants found."}
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
                {pagination}
              </Box>
            </TabsContent>

            <TabsContent value="drafts">
              <ConstantReviews />
            </TabsContent>
          </Tabs>
        )}
      </Box>
      {modalOpen && (
        <ConstantModal existing={null} close={() => setModalOpen(false)} />
      )}
    </>
  );
}
