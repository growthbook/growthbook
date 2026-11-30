import React from "react";
import { DATADOG_API_KEY_HEADER, datadogServiceName } from "shared/util";
import { webhookSecretAllowsOrigin } from "shared/validators";
import { Flex } from "@radix-ui/themes";
import { EventWebHookInterface } from "shared/types/event-webhook";
import { EventWebHookLogInterface } from "shared/types/event-webhook-log";
import { useDefinitions } from "@/services/DefinitionsContext";
import Badge from "@/ui/Badge";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import { headerSecretKey } from "@/components/EventWebHooks/datadog";

type Check = { ok: boolean; message: React.ReactNode };

function CheckRow({ ok, message }: Check) {
  return (
    <Flex align="start" gap="3">
      <Badge
        label={ok ? "OK" : "Check"}
        color={ok ? "green" : "amber"}
        variant="soft"
      />
      <Text>{message}</Text>
    </Flex>
  );
}

function useSecretsCheck(eventWebHook: EventWebHookInterface): Check {
  const { webhookSecrets } = useDefinitions();
  const { origin, host } = new URL(eventWebHook.url);

  const key = headerSecretKey(
    eventWebHook.headers ?? {},
    DATADOG_API_KEY_HEADER,
  );
  if (!key) {
    return {
      ok: false,
      message: (
        <>
          <code>{DATADOG_API_KEY_HEADER}</code> isn&apos;t set to a webhook
          secret.
        </>
      ),
    };
  }
  const secret = webhookSecrets.find((s) => s.key === key);
  if (!secret) {
    return {
      ok: false,
      message: (
        <>
          The secret <code>{key}</code> doesn&apos;t exist.
        </>
      ),
    };
  }
  if (!webhookSecretAllowsOrigin(secret, origin)) {
    return {
      ok: false,
      message: (
        <>
          The secret <code>{key}</code> isn&apos;t allowed for {host}.
        </>
      ),
    };
  }
  return {
    ok: true,
    message: `The API key secret exists and allows ${host}.`,
  };
}

function serviceCheck(service: string | null): Check {
  return service
    ? {
        ok: true,
        message: (
          <>
            Changes show on the <code>{service}</code> service.
          </>
        ),
      }
    : {
        ok: false,
        message:
          "No Datadog service is set. Changes reach Event Explorer but no service page.",
      };
}

export default function DatadogWebhookChecks({
  eventWebHook,
  logs,
  slim = false,
}: {
  eventWebHook: EventWebHookInterface;
  logs: EventWebHookLogInterface[];
  // Only the failing checks, and no auth callout.
  slim?: boolean;
}) {
  const checks = [
    useSecretsCheck(eventWebHook),
    serviceCheck(datadogServiceName(eventWebHook.datadog?.service)),
  ].filter((check) => !slim || !check.ok);

  const lastDelivery = logs[0];
  const authFailed =
    !slim &&
    lastDelivery?.result === "error" &&
    (lastDelivery.responseCode === 401 || lastDelivery.responseCode === 403);

  if (!checks.length && !authFailed) return null;
  return (
    <Flex direction="column" gap="3" mt="3">
      {checks.length ? (
        <Flex direction="column" gap="2">
          {checks.map((check, i) => (
            <CheckRow key={i} {...check} />
          ))}
        </Flex>
      ) : null}
      {authFailed && (
        <Callout status="error">
          Last delivery failed: {lastDelivery.responseCode}. Check the API key,
          and that the site matches your Datadog account.
        </Callout>
      )}
    </Flex>
  );
}
