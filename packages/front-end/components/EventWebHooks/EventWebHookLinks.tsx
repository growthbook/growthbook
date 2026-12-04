import React, { ReactNode } from "react";
import { Flex } from "@radix-ui/themes";
import { datadogSiteForUrl } from "shared/util";
import { EventWebHookInterface } from "shared/types/event-webhook";
import Link from "@/ui/Link";
import { DocLink } from "@/components/DocLink";

function links({
  payloadType,
  url,
  slack,
}: EventWebHookInterface): ReactNode | null {
  switch (payloadType) {
    case "datadog": {
      const site = datadogSiteForUrl(url);
      return (
        <>
          {site && (
            <Link href={`https://${site.app}/event/explorer`} external>
              Open in Datadog
            </Link>
          )}
          <DocLink docSection="datadogRollbacks">
            Set up rollbacks from Datadog monitors
          </DocLink>
        </>
      );
    }
    case "slack":
      // Only the Slack app knows the channel; an incoming webhook URL doesn't.
      return slack?.teamId ? (
        <>
          {slack.channelId && (
            <Link
              href={`https://slack.com/app_redirect?team=${encodeURIComponent(slack.teamId)}&channel=${encodeURIComponent(slack.channelId)}`}
              external
            >
              Open in Slack
            </Link>
          )}
          <DocLink docSection="slackTroubleshooting">
            Slack troubleshooting
          </DocLink>
        </>
      ) : (
        <DocLink docSection="slackLegacyWebhooks">
          Migrate to the Slack app
        </DocLink>
      );
    case "discord":
      return <DocLink docSection="discord">Discord setup guide</DocLink>;
    case "json":
    case "raw":
      return null;
  }
}

// Where a webhook's messages land, and its guide.
export default function EventWebHookLinks({
  eventWebHook,
}: {
  eventWebHook: EventWebHookInterface;
}) {
  const content = links(eventWebHook);
  return content ? (
    <Flex gap="4" mt="3" wrap="wrap">
      {content}
    </Flex>
  ) : null;
}
