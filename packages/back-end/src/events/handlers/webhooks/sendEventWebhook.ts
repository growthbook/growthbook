import {
  EventWebHookInterface,
  EventWebHookMethod,
} from "shared/types/event-webhook";
import {
  cancellableFetch,
  getWebhookTimeoutMs,
} from "back-end/src/util/http.util";
import { logger } from "back-end/src/util/logger";
import { SecretsReplacer } from "back-end/src/util/secrets";
import {
  EventWebHookResult,
  getEventWebHookSignatureForPayload,
} from "./event-webhooks-utils";

export async function sendEventWebhook<DataType>({
  payload,
  eventWebHook,
  method,
  applySecrets,
}: {
  payload: DataType;
  eventWebHook: EventWebHookInterface;
  method: EventWebHookMethod;
  applySecrets: SecretsReplacer;
}): Promise<EventWebHookResult> {
  const requestTimeout = getWebhookTimeoutMs(eventWebHook.timeoutSeconds);
  const maxContentSize = 1000;

  try {
    const { url, signingKey, headers = {} } = eventWebHook;

    const signature = getEventWebHookSignatureForPayload({
      signingKey,
      payload,
    });

    const result = await cancellableFetch(
      applySecrets(url, { encode: encodeURIComponent }),
      {
        headers: {
          ...applySecrets(headers),
          "Content-Type": "application/json",
          "User-Agent": "GrowthBook Webhook",
          "X-GrowthBook-Signature": signature,
        },
        method,
        body: JSON.stringify(payload),
      },
      {
        maxTimeMs: requestTimeout,
        maxContentSize: maxContentSize,
      },
    );

    const { responseWithoutBody } = result;
    const stringBody = applySecrets.redact(result.stringBody);

    if (!responseWithoutBody.ok) {
      // Server error
      return {
        result: "error",
        statusCode: responseWithoutBody.status,
        // The body says why the endpoint refused it, such as Datadog's errors.
        error: stringBody || responseWithoutBody.statusText,
      };
    }

    return {
      result: "success",
      statusCode: responseWithoutBody.status,
      responseBody: stringBody,
    };
  } catch (e) {
    // A failed request's message quotes the URL it sent
    const error = applySecrets.redact(e.message);
    logger.error({ error }, "Unknown Error");

    return {
      result: "error",
      statusCode: null,
      error,
    };
  }
}
