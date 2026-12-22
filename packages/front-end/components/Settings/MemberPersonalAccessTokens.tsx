import React, { FC, useMemo, useState } from "react";
import { ApiKeyInterface } from "shared/types/apikey";
import { ago, datetime } from "shared/dates";
import { getExpirationStatus } from "shared/api-key-expiration";
import { Box, Flex } from "@radix-ui/themes";
import { PiMagnifyingGlass } from "react-icons/pi";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import { useSearch } from "@/services/search";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import Button from "@/ui/Button";
import Badge from "@/ui/Badge";
import Callout from "@/ui/Callout";
import ConfirmDialog from "@/ui/ConfirmDialog";
import Tooltip from "@/ui/Tooltip";
import Switch from "@/ui/Switch";
import ExpiresCell from "@/components/ApiKeysTable/ExpiresCell";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import LoadingSpinner from "@/components/LoadingSpinner";
import HistoryTable from "@/components/HistoryTable";
import { SettingsPageHeader } from "@/components/Layout/SettingsPage";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";

const LastUsed: FC<{ token: ApiKeyInterface }> = ({ token }) => {
  if (token.lastUsed) {
    return (
      <Tooltip
        content={
          token.disabled
            ? `${datetime(token.lastUsed)}. This is the last time a request was attempted, successful or not.`
            : datetime(token.lastUsed)
        }
      >
        <span>{ago(token.lastUsed)}</span>
      </Tooltip>
    );
  }
  if (token.lastUsed === null) {
    return <Text color="text-low">Never</Text>;
  }
  return (
    <Tooltip content="This token was created before usage tracking was added, so we don't know when it was last used.">
      <Text color="text-low">Unknown</Text>
    </Tooltip>
  );
};

// Admin view of every member's personal access token, so a compromised one can
// be revoked without waiting on its owner. Disable only — deleting a token and
// revealing its value both stay with the member who created it.
const MemberPersonalAccessTokens: FC = () => {
  const { apiCall } = useAuth();
  const { users, settings } = useUser();
  const orgTokensDisabled = !!settings?.disablePersonalAccessTokens;
  const permissionsUtil = usePermissionsUtil();
  const canManage = permissionsUtil.canManagePersonalAccessTokens();
  const [pendingToggle, setPendingToggle] = useState<ApiKeyInterface | null>(
    null,
  );
  const [auditLogToken, setAuditLogToken] = useState<ApiKeyInterface | null>(
    null,
  );

  const {
    data,
    error: loadError,
    mutate,
  } = useApi<{ keys: ApiKeyInterface[] }>("/keys/personal-access-tokens", {
    shouldRun: () => canManage,
  });

  const rows = useMemo(
    () =>
      (data?.keys ?? []).map((token) => {
        const owner = users.get(token.userId || "");
        return {
          id: token.id || token.userId || "",
          memberName: owner?.name || "",
          memberEmail: owner?.email || "",
          description: token.description || "",
          // Sorted separately from display so "Never" and the pre-tracking
          // "Unknown" both land at the bottom instead of sorting as equal.
          lastUsedSort: token.lastUsed ? new Date(token.lastUsed).getTime() : 0,
          // No expiry sorts last rather than first, next to the keys with the
          // longest left to run.
          expiresAtSort: token.expiresAt
            ? new Date(token.expiresAt).getTime()
            : Number.MAX_SAFE_INTEGER,
          token,
        };
      }),
    [data?.keys, users],
  );

  const [showExpired, setShowExpired] = useState(false);
  const expiredCount = rows.filter(
    (r) => getExpirationStatus(r.token.expiresAt) === "expired",
  ).length;
  const visibleRows = useMemo(
    () =>
      showExpired
        ? rows
        : rows.filter(
            (r) => getExpirationStatus(r.token.expiresAt) !== "expired",
          ),
    [rows, showExpired],
  );

  const {
    items,
    searchInputProps,
    isFiltered,
    SortableTableColumnHeader,
    pagination,
  } = useSearch({
    items: visibleRows,
    localStorageKey: "memberPersonalAccessTokens",
    defaultSortField: "memberName",
    searchFields: ["memberName", "memberEmail", "description"],
    pageSize: 20,
    subtleSortIcons: true,
  });

  if (!canManage) return null;

  const pendingOwner = users.get(pendingToggle?.userId || "");
  const pendingName = pendingToggle?.description
    ? `"${pendingToggle.description}"`
    : "this token";

  // Throws so the confirm dialog stays open and shows the failure; closing on a
  // failed disable would tell the admin a compromised token is off when it isn't.
  const toggleDisabled = async (token: ApiKeyInterface) => {
    await apiCall(`/keys/${token.id}/disabled`, {
      method: "PUT",
      body: JSON.stringify({ disabled: !token.disabled }),
    });
    await mutate();
  };

  return (
    <Box mt="6" mb="4">
      <SettingsPageHeader
        as="h2"
        title="Member Tokens"
        description="Disable a member's token without removing them from your organization. Token values stay visible only to the member who created them."
      />

      {loadError ? (
        <Callout status="error">{loadError.message}</Callout>
      ) : !data ? (
        <Text as="p" color="text-mid" mb="0">
          <LoadingSpinner /> Loading...
        </Text>
      ) : rows.length === 0 ? (
        <Text as="p" color="text-mid" mb="0">
          No members have created personal access tokens.
        </Text>
      ) : (
        <>
          {orgTokensDisabled && (
            <Callout status="warning" mb="3">
              Personal access tokens are disabled for this organization, so none
              of these currently authenticate. Disabling one here still applies
              if that setting is turned back off.
            </Callout>
          )}
          <Flex align="center" gap="3" mb="2">
            <Text weight="medium">{`${visibleRows.length} token${visibleRows.length === 1 ? "" : "s"}`}</Text>
            <Box width="280px" flexShrink="0">
              <TextField
                type="search"
                aria-label="Search tokens"
                placeholder="Search tokens"
                prepend={<PiMagnifyingGlass aria-hidden />}
                {...searchInputProps}
              />
            </Box>
            {expiredCount > 0 && (
              <Switch
                ml="auto"
                size="sm"
                label={`Show expired tokens (${expiredCount})`}
                value={showExpired}
                onChange={setShowExpired}
              />
            )}
          </Flex>
          <Table variant="surface" minTableWidth={720}>
            <TableHeader>
              <TableRow style={{ whiteSpace: "nowrap" }}>
                <SortableTableColumnHeader field="memberName">
                  Member
                </SortableTableColumnHeader>
                <SortableTableColumnHeader field="description">
                  Description
                </SortableTableColumnHeader>
                <SortableTableColumnHeader field="lastUsedSort">
                  Last used
                </SortableTableColumnHeader>
                <SortableTableColumnHeader field="expiresAtSort">
                  Expires
                </SortableTableColumnHeader>
                <TableColumnHeader>
                  <span className="sr-only">Actions</span>
                </TableColumnHeader>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map(({ id, memberName, memberEmail, token }) => {
                // Never dims the action cell — an admin still needs to read and
                // click it in exactly the states that dim everything else.
                const dimmed =
                  token.disabled || orgTokensDisabled
                    ? { opacity: 0.55 }
                    : undefined;
                return (
                  <TableRow key={id}>
                    <TableCell style={dimmed}>
                      {memberEmail ? (
                        <>
                          <div>{memberName || memberEmail}</div>
                          {memberName && (
                            <Text size="sm" color="text-low">
                              {memberEmail}
                            </Text>
                          )}
                        </>
                      ) : (
                        <Tooltip content="This member is no longer part of your organization, so the token no longer authenticates.">
                          <Text color="text-low">Former member</Text>
                        </Tooltip>
                      )}
                    </TableCell>
                    <TableCell>
                      <span style={dimmed}>
                        {token.description || <Text color="text-low">—</Text>}
                      </span>
                      {token.disabled && (
                        <Tooltip
                          content={`Disabled by ${users.get(token.disabledBy ?? "")?.name || users.get(token.disabledBy ?? "")?.email || "a former member"}`}
                          enabled={
                            !!token.disabledBy &&
                            token.disabledBy !== token.userId
                          }
                        >
                          <span>
                            <Badge
                              ml="2"
                              color="red"
                              variant="soft"
                              label={
                                !token.disabledBy
                                  ? "Disabled"
                                  : token.disabledBy === token.userId
                                    ? "Disabled by member"
                                    : "Disabled by admin"
                              }
                            />
                          </span>
                        </Tooltip>
                      )}
                    </TableCell>
                    <TableCell style={dimmed}>
                      <LastUsed token={token} />
                    </TableCell>
                    <TableCell style={dimmed}>
                      <ExpiresCell
                        expiresAt={token.expiresAt}
                        maxLifetimeDays={settings?.maxPatLifetimeDays}
                      />
                    </TableCell>
                    <TableCell>
                      <Flex gap="4" justify="end">
                        <Button
                          variant="ghost"
                          color={token.disabled ? "violet" : "red"}
                          onClick={() => setPendingToggle(token)}
                        >
                          {token.disabled ? "Enable" : "Disable"}
                        </Button>
                        <Button
                          variant="ghost"
                          onClick={() => setAuditLogToken(token)}
                        >
                          Audit log
                        </Button>
                      </Flex>
                    </TableCell>
                  </TableRow>
                );
              })}
              {!items.length && (
                <TableRow>
                  <TableCell colSpan={5} style={{ textAlign: "center" }}>
                    {isFiltered
                      ? "No matching tokens found."
                      : "All of these tokens have expired."}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          {pagination}
        </>
      )}

      {pendingToggle && (
        <ConfirmDialog
          title={
            pendingToggle.disabled
              ? "Enable personal access token?"
              : "Disable personal access token?"
          }
          content={
            pendingToggle.disabled
              ? `Requests using ${pendingName} will immediately be accepted again, unless it has expired or is blocked for another reason.`
              : `Any request using ${pendingName} will be rejected until it is re-enabled.${pendingOwner ? ` ${pendingOwner.name || pendingOwner.email} keeps their access to GrowthBook and can still delete or replace the token themselves.` : ""}`
          }
          yesText={pendingToggle.disabled ? "Enable" : "Disable"}
          color={pendingToggle.disabled ? "violet" : "red"}
          onConfirm={async () => {
            await toggleDisabled(pendingToggle);
            setPendingToggle(null);
          }}
          onCancel={() => setPendingToggle(null)}
        />
      )}

      {auditLogToken && (
        <ModalStandard
          trackingEventModalType=""
          open={true}
          header={`Audit Log: ${auditLogToken.description || auditLogToken.id}`}
          close={() => setAuditLogToken(null)}
          size="lg"
        >
          <HistoryTable type="apiKey" id={auditLogToken.id} />
        </ModalStandard>
      )}
    </Box>
  );
};

export default MemberPersonalAccessTokens;
