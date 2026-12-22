import type {
  SDKConnectionSettingsRevisionSnapshot,
  SDKWebhookRevisionSnapshot,
} from "shared/validators";
import { withAbsentSdkSettings } from "shared/enterprise";
import {
  SDK_CONNECTION_SETTING_GROUPS,
  WEBHOOK_DIFF_FIELDS,
  settingChanges,
  webhookChanges,
  webhookLabel,
} from "@/components/Features/SDKConnections/SDKConnectionDiffRenders";
import { capitalizeFirstLetter } from "@/services/utils";
import {
  Bubble,
  Card,
  type CardContext,
  CardTitle,
  ChangeSection,
  InlineChange,
  Row,
} from "./ChangeCards";
import { isRecord } from "./fieldChanges";
import { keyPath } from "./utils";

type Settings = Partial<SDKConnectionSettingsRevisionSnapshot>;

function settings(v: unknown): Settings | null {
  return isRecord(v) ? (withAbsentSdkSettings(v) as Settings) : null;
}

function webhooks(v: unknown): SDKWebhookRevisionSnapshot[] {
  return Array.isArray(v) ? (v as SDKWebhookRevisionSnapshot[]) : [];
}

// A change's row, with its own comments.
function spot(ctx: CardContext, path: string, on: string) {
  return {
    target: `path:${path}`,
    aside: (
      <Bubble ctx={ctx} anchor={{ type: "path", path }} on={on.toLowerCase()} />
    ),
  };
}

// An SDK Connection draft: each group of settings it changes as its page
// groups them, then each webhook it adds, edits or removes.
export default function SdkConnectionChanges({ ctx }: { ctx: CardContext }) {
  const field = (name: string) =>
    ctx.view.changes.fields.find((f) => f.field === name);
  const connection = field("sdkConnection");
  const hooks = field("sdkWebhooks");
  const before = settings(connection?.before);
  const after = settings(connection?.after);

  const groups = SDK_CONNECTION_SETTING_GROUPS.flatMap((group) => {
    const changes = settingChanges(group, before, after);
    if (!changes.length) return [];
    const path = (key: string) => keyPath("sdkConnection", key);
    return [
      <ChangeSection
        key={group.id}
        id={`sdk:${group.id}`}
        label={group.title}
        anchor={{ type: "path", path: path(changes[0].key) }}
      >
        <Card head={<CardTitle title={group.title} />}>
          {changes.map((c) => (
            <Row
              key={c.key}
              label={c.label}
              {...spot(ctx, path(c.key), c.label)}
            >
              <InlineChange before={c.before} after={c.after} />
            </Row>
          ))}
        </Card>
      </ChangeSection>,
    ];
  });

  const webhookCards = hooks
    ? webhookChanges(webhooks(hooks.before), webhooks(hooks.after)).map(
        ({ webhook, status, fields }) => {
          const path = keyPath("sdkWebhooks", webhook.id);
          const tone = status === "changed" ? undefined : status;
          const rows =
            status === "changed"
              ? fields.map((f) => (
                  <Row
                    key={f.key}
                    label={capitalizeFirstLetter(f.label)}
                    {...spot(ctx, `${path}/${f.key}`, f.label)}
                  >
                    <InlineChange before={f.before} after={f.after} />
                  </Row>
                ))
              : WEBHOOK_DIFF_FIELDS.filter(
                  ({ key }) => (webhook[key] ?? "") !== "",
                ).map(({ key, label, display }) => (
                  <Row
                    key={key}
                    label={capitalizeFirstLetter(label)}
                    muted={status === "removed"}
                  >
                    {display(webhook[key])}
                  </Row>
                ));
          return (
            <Card
              key={webhook.id}
              tone={tone}
              head={
                <>
                  <CardTitle title={webhookLabel(webhook)} tone={tone} />
                  <span
                    style={{ marginLeft: "auto" }}
                    data-review-target={`path:${path}`}
                  >
                    <Bubble
                      ctx={ctx}
                      anchor={{ type: "path", path }}
                      on="this webhook"
                    />
                  </span>
                </>
              }
            >
              {rows}
            </Card>
          );
        },
      )
    : [];

  return (
    <>
      {groups}
      {webhookCards.length > 0 && (
        <ChangeSection
          id="sdk:webhooks"
          label="Webhooks"
          anchor={{ type: "path", path: "/sdkWebhooks" }}
        >
          <div data-review-target="path:/sdkWebhooks">{webhookCards}</div>
        </ChangeSection>
      )}
    </>
  );
}
