import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/router";
import { Flex } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { SLACK_NOTIFICATIONS_SECTION_ID } from "@/components/SlackIntegrations/SlackNotificationsAppSection";
import LoadingSpinner from "@/components/LoadingSpinner";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";

const SECTION_HREF = `/integrations/slack#${SLACK_NOTIFICATIONS_SECTION_ID}`;

const queryValue = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

// Slack's redirect target for the GrowthBook Notifications app install.
export default function SlackNotificationsInstallPage() {
  const router = useRouter();
  const { apiCall, orgId, organizations } = useAuth();
  const canManage = usePermissionsUtil().canManageIntegrations();
  const started = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);

  const code = queryValue(router.query.code);
  const state = queryValue(router.query.state);
  const slackError = queryValue(router.query.error);
  const orgName =
    organizations?.find((o) => o.id === orgId)?.name ?? "this organization";

  const complete = useCallback(
    async (body: { code: string; state?: string }) => {
      setInstalling(true);
      setError(null);
      try {
        await apiCall(
          body.state
            ? "/integrations/slack/notifications/oauth-callback"
            : "/integrations/slack/notifications/oauth-install",
          { method: "POST", body: JSON.stringify(body) },
        );
        await router.replace(SECTION_HREF);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Slack install failed.");
        setInstalling(false);
      }
    },
    [apiCall, router],
  );

  useEffect(() => {
    if (!router.isReady || started.current) return;
    if (slackError) {
      started.current = true;
      setError(
        slackError === "access_denied"
          ? "Slack install was canceled."
          : "Slack install failed. Try again.",
      );
      return;
    }
    if (code && state) {
      started.current = true;
      void complete({ code, state });
    } else if (!code) {
      started.current = true;
      void router.replace(SECTION_HREF);
    }
  }, [router, code, state, slackError, complete]);

  return (
    <Flex align="center" justify="center" p="5" style={{ minHeight: "60vh" }}>
      <Frame style={{ maxWidth: 520, width: "100%" }}>
        <Flex direction="column" gap="4">
          <Heading as="h1" size="lg" mb="0">
            GrowthBook Notifications
          </Heading>
          {error ? (
            <>
              <Callout status="error">{error}</Callout>
              <Link href={SECTION_HREF}>Back to Slack settings</Link>
            </>
          ) : code && !state ? (
            // Started from Slack: confirm which organization gets the install.
            <>
              {!canManage && (
                <Callout status="warning">
                  You can&apos;t manage integrations in {orgName}.
                </Callout>
              )}
              <Flex gap="3">
                <Button
                  onClick={() => complete({ code })}
                  loading={installing}
                  disabled={!canManage}
                >
                  Install for {orgName}
                </Button>
                <Button
                  variant="ghost"
                  disabled={installing}
                  onClick={() => router.replace(SECTION_HREF)}
                >
                  Cancel
                </Button>
              </Flex>
            </>
          ) : (
            <LoadingSpinner />
          )}
        </Flex>
      </Frame>
    </Flex>
  );
}
