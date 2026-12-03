import { useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { ago, date } from "shared/dates";
import {
  hasSuperAdminPermission,
  holdsAllSuperAdminPermissions,
  superAdminTokenGrantPermissions,
} from "shared/permissions";
import {
  SUPER_ADMIN_TOKEN_PERMISSIONS,
  SuperAdminTokenInterface,
  SuperAdminTokenPermission as Permission,
} from "shared/validators";
import LoadingOverlay from "@/components/LoadingOverlay";
import CopyableCode from "@/components/Settings/CopyableCode";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Checkbox from "@/ui/Checkbox";
import ConfirmDialog from "@/ui/ConfirmDialog";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { Select, SelectItem } from "@/ui/Select";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";

const WRAP = { overflowWrap: "anywhere" } as const;
// What each permission lets a token do over the REST API
const PERMISSION_LABELS: Record<Permission, string> = {
  view: "List organizations",
  create: "Create organizations",
  metadata: "Edit organization details",
  impersonate: "Read any organization",
  proxy: "Serve SDKs from a GrowthBook Proxy",
};
const LIFETIME_DAYS = [30, 90, 180, 365];
const NEVER = "never";

function CreateSuperAdminToken({
  close,
  onCreate,
}: {
  close: () => void;
  onCreate: (key: string) => void;
}) {
  const { apiCall } = useAuth();
  const { superAdmin } = useUser();
  const [description, setDescription] = useState("");
  const [days, setDays] = useState("90");
  const [permissions, setPermissions] = useState<Permission[]>([]);

  return (
    <ModalStandard
      trackingEventModalType=""
      open={true}
      header="Create Super Admin Token"
      close={close}
      cta="Create"
      ctaEnabled={permissions.length > 0}
      submit={async () => {
        const expiresAt = days === NEVER ? null : new Date();
        expiresAt?.setDate(expiresAt.getDate() + Number(days));
        const res = await apiCall<{ key: string }>(
          "/admin/super-admin-tokens",
          {
            method: "POST",
            body: JSON.stringify({
              description,
              permissions,
              expiresAt: expiresAt?.toISOString() ?? null,
            }),
          },
        );
        onCreate(res.key);
      }}
    >
      <Flex direction="column" gap="4">
        <TextField
          label="Name"
          required
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
        <Select label="Expires in" value={days} setValue={setDays}>
          {LIFETIME_DAYS.map((d) => (
            <SelectItem key={d} value={String(d)}>
              {d} days
            </SelectItem>
          ))}
          <SelectItem value={NEVER}>Never</SelectItem>
        </Select>
        <Flex direction="column" gap="2">
          <Text weight="semibold">Permissions</Text>
          {SUPER_ADMIN_TOKEN_PERMISSIONS.map((p) => (
            <Checkbox
              key={p}
              label={PERMISSION_LABELS[p]}
              weight="regular"
              value={permissions.includes(p)}
              disabled={
                !holdsAllSuperAdminPermissions(
                  superAdmin,
                  superAdminTokenGrantPermissions([p]),
                )
              }
              disabledMessage="You don't hold this permission"
              setValue={(v) =>
                setPermissions(
                  v ? [...permissions, p] : permissions.filter((x) => x !== p),
                )
              }
            />
          ))}
        </Flex>
      </Flex>
    </ModalStandard>
  );
}

export default function SuperAdminTokens() {
  const { apiCall } = useAuth();
  const { superAdmin } = useUser();
  const canManage = hasSuperAdminPermission(superAdmin, "grant");
  const { data, error, mutate } = useApi<{
    tokens: SuperAdminTokenInterface[];
  }>("/admin/super-admin-tokens");
  const [deleting, setDeleting] = useState<SuperAdminTokenInterface | null>(
    null,
  );
  const [creating, setCreating] = useState(false);
  const [newKey, setNewKey] = useState("");

  return (
    <>
      {creating && (
        <CreateSuperAdminToken
          close={() => setCreating(false)}
          onCreate={(key) => {
            setNewKey(key);
            mutate();
          }}
        />
      )}
      {newKey && (
        <ModalStandard
          trackingEventModalType=""
          open={true}
          header="Super Admin Token Created"
          close={() => setNewKey("")}
          closeCta="Done"
        >
          <Callout status="warning" mb="3">
            Copy this token now. It can&apos;t be shown again.
          </Callout>
          <CopyableCode value={newKey} />
        </ModalStandard>
      )}
      {deleting && (
        <ConfirmDialog
          title="Delete Super Admin Token"
          content={`Anything using "${deleting.description}" will stop working immediately.`}
          yesText="Delete"
          color="red"
          onConfirm={async () => {
            await apiCall(`/admin/super-admin-tokens/${deleting.id}`, {
              method: "DELETE",
            });
            setDeleting(null);
            mutate();
          }}
          onCancel={() => setDeleting(null)}
        />
      )}
      {canManage && (
        <Flex justify="end" mb="3">
          <Button onClick={() => setCreating(true)}>Create token</Button>
        </Flex>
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
              <TableColumnHeader>Permissions</TableColumnHeader>
              <TableColumnHeader>Created by</TableColumnHeader>
              <TableColumnHeader>Last used</TableColumnHeader>
              <TableColumnHeader>Created</TableColumnHeader>
              <TableColumnHeader>Expires</TableColumnHeader>
              <TableColumnHeader />
            </TableRow>
          </TableHeader>
          <TableBody>
            {data?.tokens.map((t) => (
              <TableRow key={t.id}>
                <TableCell maxWidth="280px" style={WRAP}>
                  <Text weight="semibold">{t.description}</Text>
                  <div>
                    <code>{t.id}</code>
                  </div>
                </TableCell>
                <TableCell>
                  <Flex gap="1" wrap="wrap">
                    {t.permissions.map((p) => (
                      <Badge key={p} label={p} color="gray" />
                    ))}
                  </Flex>
                </TableCell>
                <TableCell maxWidth="280px" style={WRAP}>
                  {t.createdBy}
                </TableCell>
                <TableCell>{t.lastUsed ? ago(t.lastUsed) : "-"}</TableCell>
                <TableCell>{date(t.dateCreated)}</TableCell>
                <TableCell>
                  {!t.expiresAt ? (
                    "Never"
                  ) : new Date(t.expiresAt) < new Date() ? (
                    <Badge label="Expired" color="red" />
                  ) : (
                    date(t.expiresAt)
                  )}
                </TableCell>
                <TableCell style={{ textAlign: "right" }}>
                  {canManage &&
                    holdsAllSuperAdminPermissions(
                      superAdmin,
                      superAdminTokenGrantPermissions(t.permissions),
                    ) && (
                      <Button
                        variant="ghost"
                        color="red"
                        size="sm"
                        onClick={() => setDeleting(t)}
                      >
                        Delete
                      </Button>
                    )}
                </TableCell>
              </TableRow>
            ))}
            {data?.tokens.length === 0 && (
              <TableRow>
                <TableCell colSpan={7}>
                  <Text color="text-mid">No super admin tokens</Text>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Box>
    </>
  );
}
