import type { SDKConnectionInterface } from "shared/types/sdk-connection";
import type { WebhookInterface } from "shared/types/webhook";
import {
  parseSdkWebhookSnapshot,
  sdkConnectionSettingsOf,
  SDKConnectionRevisionSnapshot,
} from "shared/validators";

// Webhooks are required: an empty list reads as "every webhook was added" and
// flags a false conflict.
export function sdkConnectionSnapshot(
  connection: SDKConnectionInterface,
  webhooks: WebhookInterface[],
): SDKConnectionRevisionSnapshot {
  return {
    sdkConnection: sdkConnectionSettingsOf({ ...connection }),
    sdkWebhooks: webhooks.map(parseSdkWebhookSnapshot),
  };
}
