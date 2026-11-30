import { useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { ago, date } from "shared/dates";
import { SuperAdminToken } from "shared/types/apikey";
import LoadingOverlay from "@/components/LoadingOverlay";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import ConfirmDialog from "@/ui/ConfirmDialog";
import Link from "@/ui/Link";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import Text from "@/ui/Text";

const WRAP = { overflowWrap: "anywhere" } as const;

export default function SuperAdminTokens({
  canRemove,
}: {
  canRemove: boolean;
}) {
  const { apiCall } = useAuth();
  const { data, error, mutate } = useApi<{ tokens: SuperAdminToken[] }>(
    "/admin/super-admin-tokens",
  );
  const [removing, setRemoving] = useState<SuperAdminToken | null>(null);

  return (
    <>
      {removing && (
        <ConfirmDialog
          title="Remove Super Admin Access"
          content={`"${removing.description || removing.id}" will keep working with ${removing.owner.email || "its owner"}'s regular permissions. Super admin access can't be added back to it.`}
          yesText="Remove access"
          color="red"
          onConfirm={async () => {
            await apiCall(`/admin/super-admin-tokens/${removing.id}/revoke`, {
              method: "POST",
            });
            setRemoving(null);
            mutate();
          }}
          onCancel={() => setRemoving(null)}
        />
      )}
      {error && (
        <Callout status="error" mb="3">
          {error.message}
        </Callout>
      )}
      <Box position="relative">
        {!data && !error && <LoadingOverlay />}
        <Table variant="list" stickyHeader>
          <TableHeader>
            <TableRow>
              <TableColumnHeader>Name</TableColumnHeader>
              <TableColumnHeader>Owner</TableColumnHeader>
              <TableColumnHeader>Organization</TableColumnHeader>
              <TableColumnHeader>Access</TableColumnHeader>
              <TableColumnHeader>Last Used</TableColumnHeader>
              <TableColumnHeader>Created</TableColumnHeader>
              <TableColumnHeader />
            </TableRow>
          </TableHeader>
          <TableBody>
            {data?.tokens.map((t) => (
              <TableRow key={t.id}>
                <TableCell maxWidth="280px" style={WRAP}>
                  <Text weight="semibold">{t.description || "-"}</Text>
                  <div>
                    <code>{t.id}</code>
                  </div>
                </TableCell>
                <TableCell maxWidth="280px" style={WRAP}>
                  <Link href={`/admin/user/${t.owner.id}`}>
                    {t.owner.email || t.owner.id}
                  </Link>
                </TableCell>
                <TableCell maxWidth="280px" style={WRAP}>
                  <Link href={`/admin/org/${t.organization}`}>
                    {t.organizationName || t.organization}
                  </Link>
                </TableCell>
                <TableCell>
                  <Flex gap="1" wrap="wrap">
                    <Badge
                      label={t.grandfathered ? "Grandfathered" : "Opted in"}
                      color={t.grandfathered ? "amber" : "violet"}
                    />
                    {t.visualEditor && (
                      <Badge label="Visual editor" color="gray" />
                    )}
                    {t.disabled && <Badge label="Disabled" color="red" />}
                    {t.expiresAt && new Date(t.expiresAt) < new Date() && (
                      <Badge label="Expired" color="red" />
                    )}
                  </Flex>
                </TableCell>
                <TableCell>{t.lastUsed ? ago(t.lastUsed) : "-"}</TableCell>
                <TableCell>{date(t.dateCreated)}</TableCell>
                <TableCell style={{ textAlign: "right" }}>
                  {canRemove && t.id && (
                    <Button
                      variant="ghost"
                      color="red"
                      size="sm"
                      onClick={() => setRemoving(t)}
                    >
                      Remove super admin
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
            {data?.tokens.length === 0 && (
              <TableRow>
                <TableCell colSpan={7}>
                  <Text color="text-mid">
                    No tokens have super admin access
                  </Text>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Box>
    </>
  );
}
