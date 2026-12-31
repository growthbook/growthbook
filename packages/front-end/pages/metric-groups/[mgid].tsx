import { Box, Flex } from "@radix-ui/themes";
import { useRouter } from "next/router";
import React, { useState } from "react";
import { useDefinitions } from "@/services/DefinitionsContext";
import MetricGroupDetails from "@/components/Metrics/MetricGroupDetails";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import MetricGroupModal from "@/components/Metrics/MetricGroupModal";
import Button from "@/ui/Button";
import Heading from "@/ui/Heading";
import PageHead from "@/components/Layout/PageHead";

export default function MetricGroupDetailPage() {
  const router = useRouter();
  const { mgid } = router.query;
  const { getMetricGroupById, mutateDefinitions } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const canCreate = permissionsUtil.canCreateMetricGroup();
  const group = getMetricGroupById(mgid as string);
  const [openEditModal, setOpenEditModal] = useState(false);

  if (!group) {
    return <div>Group not found</div>;
  }
  return (
    <>
      <PageHead
        breadcrumb={[
          {
            display: "Metrics",
            href: `/metrics`,
          },
          {
            display: "Metric Groups",
            href: `/metrics#metricgroups`,
          },
          { display: group.name },
        ]}
      />
      <div className="container-fluid pagecontents">
        <Flex align="center" wrap="wrap" gapX="3" mb="4">
          <Box flexGrow="1" flexShrink="1" flexBasis="300px" minWidth="0">
            <Heading
              as="h1"
              size="xl"
              weight="medium"
              overflowWrap="anywhere"
              mb="2"
            >
              {group.name}
            </Heading>
            <p>{group.description}</p>
          </Box>
          <Box flexShrink="0">
            {canCreate && (
              <Button
                variant="outline"
                onClick={() => {
                  setOpenEditModal(true);
                }}
              >
                Edit Metric Group
              </Button>
            )}
          </Box>
        </Flex>
        <div>
          <div className="table appbox gbtable table-hover">
            <MetricGroupDetails
              metricGroup={group}
              mutate={mutateDefinitions}
            />
          </div>
        </div>
        {openEditModal && (
          <MetricGroupModal
            existingMetricGroup={group}
            close={() => setOpenEditModal(false)}
            mutate={mutateDefinitions}
          />
        )}
      </div>
    </>
  );
}
