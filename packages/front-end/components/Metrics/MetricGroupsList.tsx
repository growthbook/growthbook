import React, { FC, useState } from "react";
import { FaArchive, FaExclamationTriangle } from "react-icons/fa";
import router from "next/router";
import { Box, Flex } from "@radix-ui/themes";
import { date } from "shared/dates";
import { MetricGroupInterface } from "shared/types/metric-groups";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useAuth } from "@/services/auth";
import MetricGroupModal from "@/components/Metrics/MetricGroupModal";
import Tooltip from "@/components/Tooltip/Tooltip";
import ConfirmDialog from "@/ui/ConfirmDialog";
import { useUser } from "@/services/UserContext";
import Button from "@/ui/Button";
import PremiumEmptyState from "@/components/PremiumEmptyState";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import {
  DropdownMenu,
  DropdownMenuItem,
  ROW_MENU_COLUMN_WIDTH,
  RowMenuTrigger,
} from "@/ui/DropdownMenu";
import Table, {
  TableHeader,
  TableBody,
  TableRow,
  TableColumnHeader,
  TableCell,
} from "@/ui/Table";
import { docUrl } from "@/components/DocLink";

const MetricGroupsList: FC = () => {
  const [openModal, setOpenModal] = useState(false);
  const [editModal, setEditModal] = useState<MetricGroupInterface | null>(null);
  const [archiveModal, setArchiveModal] = useState<MetricGroupInterface | null>(
    null,
  );
  const { metricGroups, mutateDefinitions, getDatasourceById } =
    useDefinitions();
  const { hasCommercialFeature } = useUser();
  const hasGroupsFeature = hasCommercialFeature("metric-groups");

  const permissionsUtil = usePermissionsUtil();
  const canEdit = permissionsUtil.canUpdateMetricGroup();
  const canCreate = permissionsUtil.canCreateMetricGroup();
  const canDelete = permissionsUtil.canDeleteMetricGroup();
  const { apiCall } = useAuth();

  const updateArchiveState = async (
    metricGroup: MetricGroupInterface,
    archived: boolean,
  ) => {
    await apiCall<{ metricGroup: MetricGroupInterface }>(
      `/metric-group/${metricGroup.id}`,
      {
        method: "PUT",
        body: JSON.stringify({
          archived: archived,
        }),
      },
    );
  };

  if (!hasGroupsFeature) {
    return (
      <div>
        <PremiumEmptyState
          title="Streamline Metric Usage in Experiments"
          description="Create reusable groups of metrics that can be ordered and added to experiments"
          commercialFeature="metric-groups"
          learnMoreLink={docUrl("metricGroups")}
          image="/images/empty-states/metric_groups.png"
        />
      </div>
    );
  }

  if (!metricGroups.length) {
    return (
      <Box className="appbox" p="5" style={{ textAlign: "center" }}>
        {openModal && (
          <MetricGroupModal
            close={() => setOpenModal(false)}
            mutate={mutateDefinitions}
          />
        )}
        <h2>Streamline Metric Usage in Experiments</h2>
        <p>
          Create groups of metrics that can be ordered and added to experiments
        </p>
        <Box mt="3">
          <Button disabled={!canCreate} onClick={() => setOpenModal(true)}>
            Add Metric Group
          </Button>
        </Box>

        <Box mt="4">
          <img
            src="/images/empty-states/metric_groups.png"
            alt="Metric Groups"
            style={{ width: "100%", maxWidth: "740px", height: "auto" }}
          />
        </Box>
      </Box>
    );
  }

  return (
    <Box>
      <Flex className="filters md-form" mb="3" align="center" justify="between">
        <div>
          Create groups of metrics that can be ordered and added to experiments
        </div>
        {canCreate && (
          <Button onClick={() => setOpenModal(true)}>Add Metric Group</Button>
        )}
      </Flex>
      <Table
        variant="list"
        stickyHeader
        roundedCorners
        scrollX
        stickyLastColumn
      >
        <TableHeader>
          <TableRow>
            <TableColumnHeader>Metric Group Name</TableColumnHeader>
            <TableColumnHeader>Description</TableColumnHeader>
            <TableColumnHeader>Datasource</TableColumnHeader>
            <TableColumnHeader>metrics</TableColumnHeader>
            <TableColumnHeader>Date Created</TableColumnHeader>
            <TableColumnHeader />
            <TableColumnHeader style={{ width: ROW_MENU_COLUMN_WIDTH }} />
          </TableRow>
        </TableHeader>
        <TableBody>
          {metricGroups.map((mg) => {
            const dsName = getDatasourceById(mg.datasource)?.name || "-";
            return (
              <TableRow
                key={mg.id}
                align="start"
                onClick={() => {
                  router.push(`/metric-groups/${mg.id}`);
                }}
                style={{
                  cursor: "pointer",
                  opacity: mg.archived ? 0.65 : 1,
                }}
              >
                <TableCell>{mg.name}</TableCell>
                <TableCell
                  style={{
                    color: "var(--gray-11)",
                    fontSize: 12,
                    paddingRight: "var(--space-5)",
                  }}
                >
                  {mg.description}
                </TableCell>
                <TableCell>{dsName}</TableCell>
                <TableCell>{mg.metrics.length}</TableCell>
                <TableCell>{date(mg.dateCreated)}</TableCell>
                <TableCell style={{ color: "var(--gray-11)" }}>
                  {mg.archived && (
                    <Tooltip
                      body={"Archived"}
                      innerClassName="p-2"
                      tipMinWidth="auto"
                    >
                      <FaArchive />
                    </Tooltip>
                  )}
                </TableCell>
                <TableCell
                  justify="end"
                  style={{ cursor: "initial", width: ROW_MENU_COLUMN_WIDTH }}
                  onClick={(e) => {
                    e.stopPropagation();
                  }}
                >
                  {canEdit || canDelete ? (
                    <DropdownMenu
                      trigger={
                        <RowMenuTrigger label={`Actions for ${mg.name}`} />
                      }
                      menuPlacement="end"
                      variant="soft"
                    >
                      {canEdit ? (
                        mg.archived ? (
                          <DropdownMenuItem
                            onClick={async () => {
                              await updateArchiveState(mg, false);
                              mutateDefinitions();
                            }}
                          >
                            Unarchive
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem onClick={() => setArchiveModal(mg)}>
                            Archive
                          </DropdownMenuItem>
                        )
                      ) : null}
                      {canDelete ? (
                        <DropdownMenuItem
                          color="red"
                          confirmation={{
                            confirmationTitle: "Delete Metric Group",
                            cta: "Delete",
                            submit: async () => {
                              await apiCall(`/metric-group/${mg.id}`, {
                                method: "DELETE",
                              });
                              mutateDefinitions();
                            },
                            getConfirmationContent: async () => (
                              <>
                                <Text as="p" color="text-mid">
                                  Are you sure? This action cannot be undone.
                                </Text>
                                <Callout status="warning" mb="0">
                                  <Flex align="center" gap="2">
                                    <FaExclamationTriangle />
                                    Metric groups are used by reference, which
                                    means if you delete this group, all
                                    experiments using it will be affected.
                                  </Flex>
                                </Callout>
                              </>
                            ),
                          }}
                        >
                          Delete
                        </DropdownMenuItem>
                      ) : null}
                    </DropdownMenu>
                  ) : null}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {editModal && (
        <MetricGroupModal
          close={() => setEditModal(null)}
          mutate={mutateDefinitions}
          existingMetricGroup={editModal}
        />
      )}
      {archiveModal && (
        <ConfirmDialog
          title="Archive this metric group?"
          content="It won't be selectable in new experiments or reports"
          yesText="Archive"
          onConfirm={async () => {
            await updateArchiveState(archiveModal, true);
            mutateDefinitions();
            setArchiveModal(null);
          }}
          onCancel={() => setArchiveModal(null)}
        />
      )}
      {openModal && (
        <MetricGroupModal
          close={() => setOpenModal(false)}
          mutate={mutateDefinitions}
        />
      )}
    </Box>
  );
};
export default MetricGroupsList;
