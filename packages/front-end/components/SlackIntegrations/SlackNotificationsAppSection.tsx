import { useEffect, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { FaSlack } from "react-icons/fa";
import { date } from "shared/dates";
import { SlackWorkspaceConnectionFrontEndInterface } from "shared/validators";
import useApi from "@/hooks/useApi";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import ConfirmDialog from "@/ui/ConfirmDialog";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";

export const SLACK_NOTIFICATIONS_SECTION_ID = "growthbook-notifications";

type SlackNotificationsAppResponse = {
  configured: boolean;
  connections: SlackWorkspaceConnectionFrontEndInterface[];
};

// The separate DM-only Slack app. Independent of GrowthBot above it.
export default function SlackNotificationsAppSection() {
  const canManage = usePermissionsUtil().canManageIntegrations();
  const { apiCall } = useAuth();
  const { getUserDisplay } = useUser();
  const { data, error, mutate } = useApi<SlackNotificationsAppResponse>(
    "/integrations/slack/notifications",
    { shouldRun: () => canManage },
  );
  const [connecting, setConnecting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [disconnectTeamId, setDisconnectTeamId] = useState<string | null>(null);

  const loaded = !!data;
  useEffect(() => {
    if (
      loaded &&
      window.location.hash === `#${SLACK_NOTIFICATIONS_SECTION_ID}`
    ) {
      document
        .getElementById(SLACK_NOTIFICATIONS_SECTION_ID)
        ?.scrollIntoView({ block: "start" });
    }
  }, [loaded]);

  if (!canManage) return null;

  const install = async () => {
    setConnecting(true);
    setActionError(null);
    try {
      const { url } = await apiCall<{ url: string }>(
        "/integrations/slack/notifications/connect",
        { method: "POST", body: JSON.stringify({}) },
      );
      window.location.assign(url);
    } catch (e) {
      setActionError(
        e instanceof Error ? e.message : "Could not start the Slack install.",
      );
      setConnecting(false);
    }
  };

  const connections = data?.connections ?? [];

  return (
    <Frame id={SLACK_NOTIFICATIONS_SECTION_ID}>
      {disconnectTeamId && (
        <ConfirmDialog
          title="Disconnect GrowthBook Notifications?"
          content="Slack direct messages stop for everyone. GrowthBot is not affected."
          yesText="Disconnect"
          onConfirm={async () => {
            await apiCall(
              `/integrations/slack/notifications/${encodeURIComponent(
                disconnectTeamId,
              )}`,
              { method: "DELETE" },
            );
            setDisconnectTeamId(null);
            await mutate();
          }}
          onCancel={() => setDisconnectTeamId(null)}
        />
      )}
      <Flex direction="column" gap="3">
        <Flex justify="between" align="center" gap="3" wrap="wrap">
          <Box>
            <Heading as="h2" size="md" mb="1">
              GrowthBook Notifications
            </Heading>
            <Text as="p" size="sm" color="text-mid" mb="0">
              Review requests and mentions as Slack direct messages.
            </Text>
          </Box>
          {data && data.configured && connections.length === 0 && (
            <Button icon={<FaSlack />} onClick={install} loading={connecting}>
              Add to Slack
            </Button>
          )}
        </Flex>
        {error && <Callout status="error">{error.message}</Callout>}
        {actionError && <Callout status="error">{actionError}</Callout>}
        {data && !data.configured && connections.length === 0 && (
          <Callout status="warning">
            Set <code>SLACK_NOTIFICATIONS_CLIENT_ID</code> and{" "}
            <code>SLACK_NOTIFICATIONS_CLIENT_SECRET</code> to enable.
          </Callout>
        )}
        {connections.map((connection) => (
          <Flex
            key={connection.teamId}
            justify="between"
            align="center"
            gap="3"
            wrap="wrap"
          >
            <Box>
              <Text as="p" weight="semibold" mb="0">
                {connection.teamName || connection.teamId}
              </Text>
              <Text as="p" size="sm" color="text-mid" mb="0">
                Installed
                {connection.installedByUserId
                  ? ` by ${getUserDisplay(connection.installedByUserId)}`
                  : ""}{" "}
                on {date(connection.dateUpdated)}
              </Text>
            </Box>
            <Button
              variant="outline"
              color="red"
              onClick={() => setDisconnectTeamId(connection.teamId)}
            >
              Disconnect
            </Button>
          </Flex>
        ))}
      </Flex>
    </Frame>
  );
}
