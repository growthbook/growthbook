import { useState } from "react";
import { useRouter } from "next/router";
import { Box, Flex } from "@radix-ui/themes";
import { date, datetime } from "shared/dates";
import {
  hasSuperAdminPermission,
  holdsAllSuperAdminPermissions,
  normalizeSuperAdmin,
} from "shared/permissions";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import { isCloud } from "@/services/env";
import PageHead from "@/components/Layout/PageHead";
import LoadingOverlay from "@/components/LoadingOverlay";
import CopyableCode from "@/components/Settings/CopyableCode";
import EditMember, {
  AdminMember,
  EditSuperAdmin,
  formatSuperAdmin,
} from "@/components/Admin/EditMember";
import KeyValues from "@/components/Admin/KeyValues";
import CardHeading from "@/components/Admin/CardHeading";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import ConfirmDialog from "@/ui/ConfirmDialog";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import Text from "@/ui/Text";

type UserDetailResponse = {
  user: AdminMember;
  organizations: {
    id: string;
    name: string;
    role?: string;
    lastLoginDate?: string;
  }[];
  logins: { ip: string; userAgent: string; dateCreated: string }[];
};

export default function AdminUserPage() {
  const router = useRouter();
  const userId = router.query.userId as string | undefined;
  const { superAdmin, license, userId: currentUserId } = useUser();
  const { apiCall } = useAuth();
  const canView = hasSuperAdminPermission(superAdmin, "view");
  const [editOpen, setEditOpen] = useState<"account" | "superAdmin" | null>(
    null,
  );
  const [suspendOpen, setSuspendOpen] = useState(false);

  const { data, error, mutate } = useApi<UserDetailResponse>(
    `/admin/user/${userId}`,
    { shouldRun: () => canView && !!userId },
  );

  if (!canView) {
    return (
      <Callout status="error">Only super admins can view this page</Callout>
    );
  }
  if (!isCloud() && license?.plan !== "enterprise") {
    return (
      <Callout status="error">
        You must be on an enterprise license to view this page
      </Callout>
    );
  }
  if (error) {
    return <Callout status="error">{error.message}</Callout>;
  }
  if (!data) {
    return <LoadingOverlay />;
  }

  const { user, organizations, logins } = data;
  const suspendBlockedReason =
    user.id === currentUserId
      ? "You can't suspend your own account."
      : !holdsAllSuperAdminPermissions(superAdmin, user.superAdmin)
        ? "This user has super admin access that you don't."
        : null;

  return (
    <Box className="pagecontents" p="3">
      <PageHead
        breadcrumb={[
          { display: "Admin", href: "/admin#members" },
          { display: user.name || user.email },
        ]}
      />
      {editOpen === "account" && (
        <EditMember
          member={user}
          onEdit={() => mutate()}
          close={() => setEditOpen(null)}
        />
      )}
      {editOpen === "superAdmin" && (
        <EditSuperAdmin
          member={user}
          onEdit={() => mutate()}
          close={() => setEditOpen(null)}
        />
      )}
      {suspendOpen && (
        <ConfirmDialog
          title={user.suspended ? "Unsuspend User" : "Suspend User"}
          content={
            user.suspended
              ? `${user.email} will regain access.`
              : `${user.email} won't be able to use the app, and their personal access tokens will stop working.`
          }
          yesText={user.suspended ? "Unsuspend" : "Suspend"}
          color={user.suspended ? "violet" : "red"}
          onConfirm={async () => {
            await apiCall("/admin/member", {
              method: "PUT",
              body: JSON.stringify({
                userId: user.id,
                suspended: !user.suspended,
              }),
            });
            await mutate();
            setSuspendOpen(false);
          }}
          onCancel={() => setSuspendOpen(false)}
        />
      )}

      <Flex justify="between" align="start" gap="4" wrap="wrap" mb="4">
        <Flex direction="column" gap="1" minWidth="0">
          <Heading as="h1" size="xl" mb="0" overflowWrap="anywhere">
            {user.name || user.email}
          </Heading>
          <Flex gap="4" wrap="wrap" align="center">
            <CopyableCode value={user.id} muted />
            {user.suspended && <Badge label="Suspended" color="red" />}
            {user.dateCreated && (
              <Text color="text-mid" size="sm">
                Created {date(user.dateCreated)}
              </Text>
            )}
          </Flex>
        </Flex>
      </Flex>

      <Flex gap="4" wrap="wrap" align="start">
        <Flex
          direction="column"
          gap="4"
          flexGrow="999"
          flexBasis="640px"
          minWidth="0"
        >
          <Box>
            <Heading as="h2" size="md" mb="3">
              Organizations
            </Heading>
            <Table variant="list" stickyHeader scrollX>
              <TableHeader>
                <TableRow>
                  <TableColumnHeader>Name</TableColumnHeader>
                  <TableColumnHeader>ID</TableColumnHeader>
                  <TableColumnHeader>Role</TableColumnHeader>
                  <TableColumnHeader>Last login</TableColumnHeader>
                </TableRow>
              </TableHeader>
              <TableBody>
                {organizations.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={4}>
                      <Text color="text-mid">
                        Not a member of any organization
                      </Text>
                    </TableCell>
                  </TableRow>
                ) : (
                  organizations.map((o) => (
                    <TableRow key={o.id}>
                      <TableCell style={{ overflowWrap: "anywhere" }}>
                        <Link href={`/admin/org/${o.id}`}>{o.name}</Link>
                      </TableCell>
                      <TableCell>
                        <CopyableCode value={o.id} />
                      </TableCell>
                      <TableCell>{o.role ?? "-"}</TableCell>
                      <TableCell>
                        {o.lastLoginDate ? date(o.lastLoginDate) : "-"}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </Box>

          <Box>
            <Heading as="h2" size="md" mb="3">
              Recent Logins
            </Heading>
            <Table variant="list" stickyHeader scrollX>
              <TableHeader>
                <TableRow>
                  <TableColumnHeader>Date</TableColumnHeader>
                  <TableColumnHeader>IP address</TableColumnHeader>
                  <TableColumnHeader>User agent</TableColumnHeader>
                </TableRow>
              </TableHeader>
              <TableBody>
                {logins.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={3}>
                      <Text color="text-mid">
                        No logins recorded in the last 90 days
                      </Text>
                    </TableCell>
                  </TableRow>
                ) : (
                  logins.map((login, i) => (
                    <TableRow key={`${login.dateCreated}-${i}`}>
                      <TableCell>{datetime(login.dateCreated)}</TableCell>
                      <TableCell>
                        <CopyableCode value={login.ip} />
                      </TableCell>
                      <TableCell>
                        <Text overflowWrap="anywhere">{login.userAgent}</Text>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </Box>
        </Flex>

        <Flex direction="column" flexGrow="1" flexBasis="360px" minWidth="0">
          <Frame py="4" px="5">
            <CardHeading
              title="Account"
              onEdit={
                hasSuperAdminPermission(superAdmin, "users")
                  ? () => setEditOpen("account")
                  : undefined
              }
            />
            <KeyValues
              items={[
                {
                  label: "Email",
                  value: (
                    <Flex align="center" gap="2" wrap="wrap">
                      {user.email}
                      <Badge
                        label={user.verified ? "Verified" : "Unverified"}
                        color={user.verified ? "green" : "amber"}
                      />
                    </Flex>
                  ),
                },
                {
                  label: "Sign-in identity",
                  value: user.authSubject ? (
                    <CopyableCode value={user.authSubject} muted />
                  ) : (
                    "Not bound"
                  ),
                },
              ]}
            />
          </Frame>

          <Frame py="4" px="5">
            <CardHeading
              title="Super Admin"
              // The server refuses changes to your own access
              onEdit={
                hasSuperAdminPermission(superAdmin, "grant") &&
                user.id !== currentUserId
                  ? () => setEditOpen("superAdmin")
                  : undefined
              }
            />
            {normalizeSuperAdmin(user.superAdmin) ? (
              <KeyValues
                items={[
                  {
                    label: "Access",
                    value: formatSuperAdmin(user.superAdmin),
                  },
                ]}
              />
            ) : (
              <Text color="text-mid">Regular user. No super admin access.</Text>
            )}
          </Frame>

          {hasSuperAdminPermission(superAdmin, "suspend") && (
            <Frame py="4" px="5">
              <CardHeading title="Danger Zone" />
              <Flex align="center" justify="between" gap="3">
                <Flex direction="column">
                  <Text>{user.suspended ? "Unsuspend" : "Suspend"} user</Text>
                  {suspendBlockedReason && (
                    <Text size="sm" color="text-mid">
                      {suspendBlockedReason}
                    </Text>
                  )}
                </Flex>
                <Button
                  size="sm"
                  variant="outline"
                  color={user.suspended ? "violet" : "red"}
                  disabled={!!suspendBlockedReason}
                  onClick={() => setSuspendOpen(true)}
                >
                  {user.suspended ? "Unsuspend" : "Suspend"}
                </Button>
              </Flex>
            </Frame>
          )}
        </Flex>
      </Flex>
    </Box>
  );
}
