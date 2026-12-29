import { Box, Flex } from "@radix-ui/themes";
import { FC, useState } from "react";
import { MemberRoleWithProjects } from "shared/types/organization";
import { getDefaultRole } from "shared/permissions";
import { useAuth } from "@/services/auth";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import UpgradeModal from "@/components/Settings/UpgradeModal";
import { useUser } from "@/services/UserContext";
import UpgradeMessage from "@/components/Marketing/UpgradeMessage";
import useOrgLimits from "@/hooks/useOrgLimits";
import RoleRulesTable from "./RoleRulesTable";

const AddOrphanedUserModal: FC<{
  mutate: () => void;
  close: () => void;
  name: string;
  email: string;
  id: string;
}> = ({ mutate, close, name, email, id }) => {
  const { license, seatsInUse, organization, effectiveAccountPlan } = useUser();

  const [showUpgradeModal, setShowUpgradeModal] = useState(false);

  const { orgSupportsRoles } = useOrgLimits();
  const [value, setValue] = useState<MemberRoleWithProjects>({
    projectRoles: [],
    ...getDefaultRole(organization),
    ...(orgSupportsRoles() ? {} : { role: "admin" }),
  });

  const { apiCall } = useAuth();

  if (showUpgradeModal) {
    return (
      <UpgradeModal
        close={close}
        source="add orphaned user"
        commercialFeature="advanced-permissions"
      />
    );
  }

  // Hit a hard cap and needs to contact sales to increase the number of seats on their license
  if (
    ["pro", "pro_sso", "enterprise"].includes(effectiveAccountPlan || "") &&
    license &&
    license.hardCap &&
    (license?.seats || 0) < seatsInUse + 1
  ) {
    return (
      <ModalStandard
        trackingEventModalType=""
        open={true}
        close={close}
        closeCta="Close"
        size="md"
        header="Reached seat limit"
      >
        <div>
          Whoops! You reached the seat limit on your license. To increase your
          number of seats, please contact{" "}
          <a href="mailto:sales@growthbook.io" target="_blank" rel="noreferrer">
            sales@growthbook.io
          </a>
          .
        </div>
      </ModalStandard>
    );
  }

  return (
    <ModalStandard
      trackingEventModalType=""
      close={close}
      header="Add User"
      open={true}
      size="xl"
      cta="Add"
      submit={async () => {
        await apiCall<{
          emailSent: boolean;
          inviteUrl: string;
          status: number;
          message?: string;
        }>(`/orphaned-users/${id}/add`, {
          method: "POST",
          body: JSON.stringify(value),
        });
        mutate();
      }}
    >
      <Flex direction="column" gap="4">
        <Box>
          <strong>{name}</strong> ({email})
        </Box>
        <RoleRulesTable value={value} setValue={setValue} />
        <UpgradeMessage
          showUpgradeModal={() => setShowUpgradeModal(true)}
          commercialFeature="advanced-permissions"
          upgradeMessage="enable per-environment and per-project permissions"
        />
      </Flex>
    </ModalStandard>
  );
};

export default AddOrphanedUserModal;
