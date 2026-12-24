import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { date, datetime } from "shared/dates";
import {
  SavedGroupInterface,
  SavedGroupWithoutValues,
} from "shared/types/saved-group";
import { isProjectListValidForProject, truncateString } from "shared/util";
import { Box, Flex } from "@radix-ui/themes";
import WatchToggle from "@/components/Notifications/WatchToggle";
import { useWatching } from "@/services/WatchProvider";
import Heading from "@/ui/Heading";
import { useAuth } from "@/services/auth";
import { useAddComputedFields, useSearch } from "@/services/search";
import LoadingOverlay from "@/components/LoadingOverlay";
import Button from "@/ui/Button";
import Field from "@/components/Forms/Field";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import ProjectBadges from "@/components/ProjectBadges";
import Tooltip from "@/ui/Tooltip";
import Table, {
  TableHeader,
  TableBody,
  TableRow,
  TableColumnHeader,
  TableCell,
} from "@/ui/Table";
import { useSavedGroupDraftStates } from "@/hooks/useSavedGroupDraftStates";
import SavedGroupSearchFilters from "@/components/Search/SavedGroupSearchFilters";
import SearchFilterRow from "@/components/Search/SearchFilterRow";
import TruncatedConditionDisplay from "./TruncatedConditionDisplay";
import SavedGroupForm from "./SavedGroupForm";
import SavedGroupDeleteModal from "./SavedGroupDeleteModal";

export interface Props {
  groups: SavedGroupWithoutValues[];
  mutate: () => void | Promise<void>;
}

export default function ConditionGroups({ groups, mutate }: Props) {
  const [savedGroupForm, setSavedGroupForm] =
    useState<null | Partial<SavedGroupInterface>>(null);
  const [deleteModal, setDeleteModal] =
    useState<SavedGroupWithoutValues | null>(null);
  const { project, projects, getProjectById } = useDefinitions();
  const { getOwnerDisplay } = useUser();

  const permissionsUtil = usePermissionsUtil();
  const canCreate = permissionsUtil.canViewSavedGroupModal(project, projects);
  const { apiCall } = useAuth();

  const draftHook = useSavedGroupDraftStates();

  const conditionGroups = useMemo(() => {
    return groups.filter((g) => g.type === "condition");
  }, [groups]);

  const filteredConditionGroups = useMemo(
    () =>
      project
        ? conditionGroups.filter((group) =>
            isProjectListValidForProject(group.projects, project),
          )
        : conditionGroups,
    [conditionGroups, project],
  );

  const { isWatching } = useWatching();
  const [showArchived, setShowArchived] = useState(false);

  const conditionGroupsWithOwners = useAddComputedFields(
    filteredConditionGroups,
    (group) => {
      const projectNames = (group.projects ?? [])
        .map((id) => getProjectById(id)?.name ?? "")
        .filter(Boolean);
      return {
        ownerNameDisplay: getOwnerDisplay(group.owner),
        projectNames,
      };
    },
    [getOwnerDisplay, getProjectById],
  );

  const hasArchived = conditionGroups.some((g) => g.archived);

  const {
    items,
    searchInputProps,
    isFiltered,
    SortableTableColumnHeader,
    pagination,
    syntaxFilters,
    setSearchValue,
  } = useSearch({
    items: conditionGroupsWithOwners,
    localStorageKey: "savedGroupsRuntime",
    searchTermFilterDeps: [draftHook.draftStates, isWatching],
    defaultSortField: "dateCreated",
    defaultSortDir: -1,
    searchFields: ["groupName^3", "condition^2", "ownerNameDisplay"],
    pageSize: 50,
    updateSearchQueryOnChange: true,
    filterResults: !showArchived
      ? (items) => items.filter((g) => !g.archived)
      : undefined,
    searchTermFilters: {
      is: (item) => {
        const is: string[] = [];
        if (item.archived) is.push("archived");
        if (isWatching("saved-group", item.id)) is.push("watched");
        return is;
      },
      has: (item) => {
        const has: string[] = [];
        if (draftHook.draftStates[item.id]) has.push("draft", "drafts");
        return has;
      },
      owner: (item) => item.ownerNameDisplay,
      project: (item) => [...(item.projects ?? []), ...item.projectNames],
    },
  });

  // Sync showArchived state from is:archived syntax filter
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

  if (!conditionGroups) return <LoadingOverlay />;

  return (
    <>
      {deleteModal && (
        <SavedGroupDeleteModal
          savedGroup={deleteModal}
          close={() => setDeleteModal(null)}
          onDelete={async () => {
            await apiCall(`/saved-groups/${deleteModal.id}`, {
              method: "DELETE",
            });
            mutate();
          }}
        />
      )}
      <Box mt="4" mb="5" p="4" className="appbox">
        {savedGroupForm && (
          <SavedGroupForm
            close={() => setSavedGroupForm(null)}
            current={savedGroupForm}
            type="condition"
            mutate={mutate}
          />
        )}
        <Flex
          align="center"
          justify="between"
          gapX="4"
          gapY="2"
          wrap="wrap"
          mb="1"
        >
          <Heading as="h2" size="lg" mb="0">
            Condition Groups
          </Heading>
          <Tooltip
            content="You do not have permission to create Saved Groups."
            enabled={!canCreate}
          >
            {/* A disabled button gets no hover events, so the tooltip wraps a span */}
            <span style={{ flexShrink: 0 }}>
              <Button
                disabled={!canCreate}
                onClick={() => setSavedGroupForm({})}
              >
                Add Condition Group
              </Button>
            </span>
          </Tooltip>
        </Flex>
        <p className="text-gray mb-1">
          Set up advanced targeting rules based on user attributes.
        </p>
        <p className="text-gray">
          For example, target users located in the US <b>and</b> on a mobile
          device.
        </p>
        {filteredConditionGroups.length > 0 && (
          <>
            <SearchFilterRow
              mb="4"
              search={
                <Field
                  size="legacy"
                  placeholder="Search..."
                  type="search"
                  {...searchInputProps}
                />
              }
              filters={
                <SavedGroupSearchFilters
                  searchInputProps={searchInputProps}
                  syntaxFilters={syntaxFilters}
                  setSearchValue={setSearchValue}
                  groups={filteredConditionGroups}
                  hasArchived={hasArchived}
                />
              }
            />
            <Table variant="list" stickyHeader roundedCorners>
              <TableHeader>
                <TableRow>
                  <SortableTableColumnHeader
                    field="groupName"
                    style={{ maxWidth: 200 }}
                  >
                    Name
                  </SortableTableColumnHeader>
                  <SortableTableColumnHeader field="condition">
                    Condition
                  </SortableTableColumnHeader>
                  <TableColumnHeader>Description</TableColumnHeader>
                  <TableColumnHeader>Projects</TableColumnHeader>
                  <SortableTableColumnHeader field="dateUpdated">
                    Last Modified
                  </SortableTableColumnHeader>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((s) => {
                  return (
                    <TableRow key={s.id}>
                      <TableCell style={{ width: 250 }}>
                        <Flex align="center" gap="2">
                          <Link
                            href={`/saved-groups/${s.id}`}
                            style={{
                              color: "var(--gray-12)",
                              display: "-webkit-box",
                              WebkitLineClamp: 3,
                              WebkitBoxOrient: "vertical",
                              textOverflow: "ellipsis",
                              overflow: "hidden",
                              lineHeight: "1.2em",
                              wordBreak: "break-word",
                              overflowWrap: "anywhere",
                            }}
                          >
                            {s.groupName}
                          </Link>
                          <WatchToggle
                            type="saved-group"
                            id={s.id}
                            name={s.groupName}
                          />
                        </Flex>
                      </TableCell>
                      <TableCell style={{ width: 400 }}>
                        <TruncatedConditionDisplay
                          condition={s.condition || ""}
                          savedGroups={[]}
                        />
                      </TableCell>
                      <TableCell style={{ minWidth: 200 }}>
                        {truncateString(s.description || "", 40)}
                      </TableCell>
                      <TableCell>
                        {(s?.projects?.length || 0) > 0 ? (
                          <ProjectBadges
                            resourceType="saved group"
                            projectIds={s.projects}
                          />
                        ) : (
                          <ProjectBadges resourceType="saved group" />
                        )}
                      </TableCell>
                      <TableCell title={datetime(s.dateUpdated)}>
                        {date(s.dateUpdated)}
                      </TableCell>
                    </TableRow>
                  );
                })}
                {!items.length && isFiltered && (
                  <TableRow>
                    <TableCell colSpan={5} style={{ textAlign: "center" }}>
                      No matching saved groups
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
            {pagination}
          </>
        )}
      </Box>
    </>
  );
}
