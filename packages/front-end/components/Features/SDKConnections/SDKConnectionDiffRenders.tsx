import { ReactNode } from "react";
import type { SavedGroupFormat } from "shared/types/sdk-connection";
import isEqual from "lodash/isEqual";
import { Box } from "@radix-ui/themes";
import {
  SDKConnectionRevisionSnapshot,
  SDKConnectionSettingsRevisionSnapshot,
  SDKWebhookRevisionSnapshot,
  webhookHeadersObject,
  withoutProxySettings,
} from "shared/validators";
import { isCloud } from "@/services/env";
import Text from "@/ui/Text";
import {
  ChangeField,
  ProjectName,
} from "@/components/AuditHistoryExplorer/DiffRenderUtils";
import {
  CATEGORY_TITLES,
  SAVED_GROUP_FORMAT_LABELS,
  SETTING_TITLES,
} from "@/components/Features/SDKConnections/sdkConnectionSettingLabels";
import { PAYLOAD_FORMAT_LABELS } from "@/components/Features/SDKConnections/SdkWebhooks";
import { TRACES_TITLE } from "@/components/Features/SDKConnections/SDKConnectionAdvancedSettings";
import type { DiffBadge } from "@/components/AuditHistoryExplorer/types";
import { RevisionDiffConfig } from "@/components/Revision/useRevisionDiff";
import { snapshotWithAbsentSettings } from "@/components/Features/SDKConnections/sdkConnectionRules";
import { draftLandedState } from "@/components/Revision/revisionUtils";

type Pre = Partial<SDKConnectionRevisionSnapshot> | null;
type Post = Partial<SDKConnectionRevisionSnapshot>;

function preConn(
  pre: Pre,
): Partial<SDKConnectionSettingsRevisionSnapshot> | null {
  return pre?.sdkConnection ?? null;
}
function postConn(
  post: Post,
): Partial<SDKConnectionSettingsRevisionSnapshot> | null {
  return post.sdkConnection ?? null;
}

// On/Off, as the settings cards read.
function boolDisplay(v: unknown): ReactNode {
  if ((v ?? null) === null) return <em>—</em>;
  return v ? "On" : "Off";
}

function strDisplay(v: unknown): ReactNode {
  if ((v ?? null) === null || v === "") return <em>—</em>;
  return String(v);
}

function ProjectNames({ ids }: { ids: unknown }) {
  if (!Array.isArray(ids) || !ids.length) return <em>—</em>;
  return (
    <>
      {ids.map((id: string, i) => (
        <span key={id}>
          {i > 0 && ", "}
          <ProjectName id={id} />
        </span>
      ))}
    </>
  );
}

function arrayDisplay(v: unknown): ReactNode {
  if (!Array.isArray(v) || v.length === 0) return <em>—</em>;
  return v.join(", ");
}

type Settings = Partial<SDKConnectionSettingsRevisionSnapshot>;
type SettingKey = keyof SDKConnectionSettingsRevisionSnapshot;

type SettingField = {
  key: SettingKey;
  label: string;
  display: (v: unknown) => ReactNode;
  // Unset on the newer side counts as unchanged, unless this compares it.
  same?: (before: unknown, after: unknown) => boolean;
};

const on = (key: SettingKey, label: string): SettingField => ({
  key,
  label,
  display: boolDisplay,
});

export type SettingChange = {
  key: SettingKey;
  label: string;
  before: ReactNode;
  after: ReactNode;
};

export type SettingGroup = {
  id: string;
  title: string;
  fields: SettingField[];
};

// Every setting a revision can change, grouped as its page groups them.
export const SDK_CONNECTION_SETTING_GROUPS: SettingGroup[] = [
  {
    id: "connection",
    title: "Connection",
    fields: [
      { key: "name", label: "Name", display: strDisplay },
      // Picked in the code snippet modal; without a row its revisions read
      // as empty and a draft behind it never shows as behind.
      {
        key: "eventTracker",
        label: "Event tracker",
        display: strDisplay,
        same: (a, b) => (a ?? "") === (b ?? ""),
      },
    ],
  },
  {
    id: "scope",
    title: "Scope",
    fields: [
      { key: "environment", label: "Environment", display: strDisplay },
      {
        key: "projects",
        label: "Projects",
        display: (v) => <ProjectNames ids={v} />,
      },
      { key: "languages", label: "Languages / SDKs", display: arrayDisplay },
      { key: "sdkVersion", label: "SDK version", display: strDisplay },
      on("includeReferencedPrerequisites", SETTING_TITLES.prerequisites),
    ],
  },
  {
    id: "security",
    title: CATEGORY_TITLES.payloadSecurity,
    fields: [
      on("encryptPayload", SETTING_TITLES.encryptPayload),
      on("hashSecureAttributes", SETTING_TITLES.hashSecureAttributes),
      on("remoteEvalEnabled", "Remote evaluation"),
    ],
  },
  {
    id: "experiments",
    title: CATEGORY_TITLES.experiments,
    fields: [
      on("includeVisualExperiments", SETTING_TITLES.visualEditor),
      on("includeRedirectExperiments", SETTING_TITLES.urlRedirect),
      on("allowCustomJs", SETTING_TITLES.customJs),
      on("allowCrossOriginRedirects", SETTING_TITLES.crossOriginRedirects),
      // Worded the other way round from what it stores.
      {
        key: "includeExperimentNames",
        label: SETTING_TITLES.hideNames,
        display: (v) => boolDisplay(typeof v === "boolean" ? !v : v),
      },
    ],
  },
  {
    id: "metadata",
    title: CATEGORY_TITLES.payloadMetadata,
    fields: [
      on("includeProjectIdInMetadata", SETTING_TITLES.projectIds),
      on("includeCustomFieldsInMetadata", SETTING_TITLES.customFields),
      on("includeTagsInMetadata", SETTING_TITLES.tags),
      on("includeExperimentScheduleInMetadata", SETTING_TITLES.scheduleDates),
      // Still diffed for API callers that write the deprecated boolean.
      on("savedGroupReferencesEnabled", SETTING_TITLES.savedGroupReferences),
      {
        key: "savedGroupFormat",
        label: SETTING_TITLES.savedGroupReferences,
        display: (v) =>
          typeof v === "string" && v in SAVED_GROUP_FORMAT_LABELS ? (
            SAVED_GROUP_FORMAT_LABELS[v as SavedGroupFormat]
          ) : (
            <em>—</em>
          ),
      },
      {
        key: "allowedCustomFieldsInMetadata",
        label: "Allowed custom fields",
        display: arrayDisplay,
      },
    ],
  },
  {
    id: "observability",
    title: CATEGORY_TITLES.observability,
    fields: [
      on("includeRuleIds", SETTING_TITLES.ruleIds),
      on("includeDraftExperimentRefs", SETTING_TITLES.draftRules),
      on("includeDraftExperiments", SETTING_TITLES.draftExperiments),
      on("tracesEnabled", TRACES_TITLE),
    ],
  },
  {
    id: "proxy",
    title: "Proxy",
    fields: [
      on("proxyEnabled", "GrowthBook Proxy"),
      { key: "proxyHost", label: "Proxy host", display: strDisplay },
    ],
  },
  {
    id: "archived",
    title: "Archived",
    fields: [
      {
        key: "archived",
        label: "Status",
        display: (v) => (
          <Text color={v ? "text-low" : "text-mid"}>
            {v ? "Archived" : "Active"}
          </Text>
        ),
        same: (a, b) => b === undefined || !!a === !!b,
      },
    ],
  },
];

// A group's settings the newer side changes.
export function settingChanges(
  group: SettingGroup,
  before: Settings | null,
  after: Settings | null,
): SettingChange[] {
  if (!after) return [];
  return group.fields.flatMap(({ key, label, display, same }) => {
    const was = before?.[key];
    const now = after[key];
    const unchanged = same
      ? same(was, now)
      : now === undefined || isEqual(was, now);
    return unchanged
      ? []
      : [{ key, label, before: display(was), after: display(now) }];
  });
}

function changeRows(changes: SettingChange[]): ReactNode | null {
  return changes.length ? (
    <Box mt="1">
      {changes.map((c) => (
        <ChangeField
          key={c.key}
          label={c.label}
          changed
          oldNode={c.before}
          newNode={c.after}
        />
      ))}
    </Box>
  ) : null;
}

function toggleBadge(
  p0: Partial<SDKConnectionSettingsRevisionSnapshot> | null,
  p1: Partial<SDKConnectionSettingsRevisionSnapshot>,
  key: keyof SDKConnectionSettingsRevisionSnapshot,
  on: string,
  off: string,
): DiffBadge[] {
  const v = p1[key];
  if (v === undefined || isEqual(p0?.[key], v)) return [];
  return [
    v ? { label: on, action: "added" } : { label: off, action: "removed" },
  ];
}

function getSDKConnectionScopeBadges(pre: Pre, post: Post): DiffBadge[] {
  const p0 = preConn(pre);
  const p1 = postConn(post);
  if (!p1) return [];
  const badges: DiffBadge[] = [];

  if (
    !isEqual(p0?.environment, p1.environment) &&
    p1.environment !== undefined
  ) {
    badges.push({ label: "Edit environment", action: "edit environment" });
  }

  if (!isEqual(p0?.projects, p1.projects) && p1.projects !== undefined) {
    const preProjects = p0?.projects ?? [];
    const postProjects = p1.projects;
    const added = postProjects.filter((p) => !preProjects.includes(p));
    const removed = preProjects.filter((p) => !postProjects.includes(p));
    if (added.length)
      badges.push({
        label: `+${added.length} project${added.length !== 1 ? "s" : ""}`,
        action: "add project",
      });
    if (removed.length)
      badges.push({
        label: `-${removed.length} project${removed.length !== 1 ? "s" : ""}`,
        action: "remove project",
      });
    if (!added.length && !removed.length)
      badges.push({ label: "Edit projects", action: "edit projects" });
  }

  if (!isEqual(p0?.languages, p1.languages) && p1.languages !== undefined) {
    badges.push({ label: "Edit languages", action: "edit languages" });
  }

  if (!isEqual(p0?.sdkVersion, p1.sdkVersion) && p1.sdkVersion !== undefined) {
    badges.push({ label: "Edit SDK version", action: "edit SDK version" });
  }

  badges.push(
    ...toggleBadge(
      p0,
      p1,
      "includeReferencedPrerequisites",
      "Prerequisite flags included",
      "Prerequisite flags excluded",
    ),
  );

  return badges;
}

function getSDKConnectionSecurityBadges(pre: Pre, post: Post): DiffBadge[] {
  const p0 = preConn(pre);
  const p1 = postConn(post);
  if (!p1) return [];
  return [
    ...toggleBadge(
      p0,
      p1,
      "encryptPayload",
      "Encrypt payload enabled",
      "Encrypt payload disabled",
    ),
    ...toggleBadge(
      p0,
      p1,
      "hashSecureAttributes",
      "Hash secure attributes enabled",
      "Hash secure attributes disabled",
    ),
  ];
}

function getSDKConnectionProxyBadges(pre: Pre, post: Post): DiffBadge[] {
  const p0 = preConn(pre);
  const p1 = postConn(post);
  if (!p1) return [];
  const badges: DiffBadge[] = [];

  badges.push(
    ...toggleBadge(p0, p1, "proxyEnabled", "Proxy enabled", "Proxy disabled"),
  );

  if (p1.proxyHost !== undefined && !isEqual(p0?.proxyHost, p1.proxyHost)) {
    badges.push({ label: "Edit proxy host", action: "edit proxy host" });
  }

  return badges;
}

function getSDKConnectionNameBadges(pre: Pre, post: Post): DiffBadge[] {
  const p0 = preConn(pre);
  const p1 = postConn(post);
  if (!p1) return [];
  if (!isEqual(p0?.name, p1.name) && p1.name !== undefined) {
    return [{ label: "Rename", action: "edit name" }];
  }
  return [];
}

function getSDKConnectionArchivedBadges(pre: Pre, post: Post): DiffBadge[] {
  const p0 = preConn(pre);
  const p1 = postConn(post);
  if (!p1) return [];
  const preArchived = !!p0?.archived;
  const postArchived = !!p1.archived;
  if (p1.archived === undefined || preArchived === postArchived) return [];
  return postArchived
    ? [{ label: "Archive", action: "archive" }]
    : [{ label: "Unarchive", action: "unarchive" }];
}

function timeoutDisplay(v: number | null | undefined): ReactNode {
  return (v ?? null) === null ? <em>Default</em> : `${v}s`;
}

export function webhookLabel(wh: SDKWebhookRevisionSnapshot): string {
  return wh.name || wh.endpoint || wh.id;
}

// Headers can carry secrets, so their change is shown without the values.
export const WEBHOOK_DIFF_FIELDS: {
  key: keyof SDKWebhookRevisionSnapshot;
  label: string;
  display: (value: unknown) => ReactNode;
}[] = [
  { key: "name", label: "name", display: (v) => strDisplay(v as string) },
  {
    key: "endpoint",
    label: "endpoint",
    display: (v) => strDisplay(v as string),
  },
  {
    key: "httpMethod",
    label: "method",
    display: (v) => strDisplay(v as string),
  },
  {
    key: "payloadFormat",
    label: "payload format",
    display: (v) =>
      strDisplay(PAYLOAD_FORMAT_LABELS[v as string] ?? (v as string)),
  },
  {
    key: "payloadKey",
    label: "payload key",
    display: (v) => strDisplay(v as string),
  },
  {
    key: "timeoutSeconds",
    label: "timeout",
    display: (v) => timeoutDisplay(v as number | undefined),
  },
  {
    key: "headers",
    label: "headers",
    display: (v) => {
      const names = headerNames(v);
      return names.length ? names.join(", ") : <em>none</em>;
    },
  },
];

const headerNames = (headers: unknown): string[] =>
  Object.keys(
    webhookHeadersObject(typeof headers === "string" ? headers : undefined),
  );

export type WebhookChange = {
  webhook: SDKWebhookRevisionSnapshot;
  status: "new" | "removed" | "changed";
  // For a changed webhook, the fields it changes.
  fields: { key: string; label: string; before: ReactNode; after: ReactNode }[];
};

// Added webhooks first, then edited, then removed.
export function webhookChanges(
  before: SDKWebhookRevisionSnapshot[],
  after: SDKWebhookRevisionSnapshot[],
): WebhookChange[] {
  const beforeById = new Map(before.map((w) => [w.id, w]));
  const afterIds = new Set(after.map((w) => w.id));
  const fields = (
    old: SDKWebhookRevisionSnapshot,
    wh: SDKWebhookRevisionSnapshot,
  ) =>
    WEBHOOK_DIFF_FIELDS.flatMap(({ key, label, display }) => {
      if (isEqual(old[key] ?? null, wh[key] ?? null)) return [];
      // Same header names with new values: say so, without the values.
      const valuesOnly =
        key === "headers" &&
        headerNames(old.headers).length > 0 &&
        isEqual(headerNames(old.headers), headerNames(wh.headers));
      return [
        {
          key,
          label,
          before: display(old[key]),
          after: valuesOnly ? <em>values changed</em> : display(wh[key]),
        },
      ];
    });
  return [
    ...after
      .filter((w) => !beforeById.has(w.id))
      .map((webhook) => ({ webhook, status: "new" as const, fields: [] })),
    ...after.flatMap((webhook) => {
      const old = beforeById.get(webhook.id);
      if (!old || isEqual(old, webhook)) return [];
      return [
        { webhook, status: "changed" as const, fields: fields(old, webhook) },
      ];
    }),
    ...before
      .filter((w) => !afterIds.has(w.id))
      .map((webhook) => ({ webhook, status: "removed" as const, fields: [] })),
  ];
}

function renderSDKConnectionWebhooks(pre: Pre, post: Post): ReactNode | null {
  if (!post.sdkWebhooks) return null;
  const rows = webhookChanges(pre?.sdkWebhooks ?? [], post.sdkWebhooks).flatMap(
    ({ webhook, status, fields }) =>
      status === "changed"
        ? fields.map((f) => (
            <ChangeField
              key={`${f.key}-${webhook.id}`}
              label={`${webhookLabel(webhook)} ${f.label}`}
              changed
              oldNode={f.before}
              newNode={f.after}
            />
          ))
        : [
            <ChangeField
              key={`${status}-${webhook.id}`}
              label={webhookLabel(webhook)}
              changed
              oldNode={
                status === "removed" ? strDisplay(webhook.endpoint) : <em>—</em>
              }
              newNode={
                status === "new" ? strDisplay(webhook.endpoint) : <em>—</em>
              }
            />,
          ],
  );
  return rows.length ? <Box mt="1">{rows}</Box> : null;
}

function getSDKConnectionWebhookBadges(pre: Pre, post: Post): DiffBadge[] {
  const preWebhooks = pre?.sdkWebhooks ?? [];
  const postWebhooks = post.sdkWebhooks ?? [];

  const preById = new Map(preWebhooks.map((w) => [w.id, w]));
  const postById = new Map(postWebhooks.map((w) => [w.id, w]));

  const added = postWebhooks.filter((w) => !preById.has(w.id)).length;
  const removed = preWebhooks.filter((w) => !postById.has(w.id)).length;
  const changed = postWebhooks.filter((w) => {
    const old = preById.get(w.id);
    return old && !isEqual(old, w);
  }).length;

  const badges: DiffBadge[] = [];
  if (added)
    badges.push({
      label: `+${added} webhook${added !== 1 ? "s" : ""}`,
      action: "add webhook",
    });
  if (removed)
    badges.push({
      label: `-${removed} webhook${removed !== 1 ? "s" : ""}`,
      action: "remove webhook",
    });
  if (changed && !added && !removed)
    badges.push({ label: "Edit webhook", action: "edit webhook" });
  return badges;
}

const SETTING_BADGES: Record<
  string,
  ((pre: Pre, post: Post) => DiffBadge[]) | undefined
> = {
  connection: getSDKConnectionNameBadges,
  scope: getSDKConnectionScopeBadges,
  security: getSDKConnectionSecurityBadges,
  proxy: getSDKConnectionProxyBadges,
  archived: getSDKConnectionArchivedBadges,
};

// Settings sections share the `sdkConnection` key; each renders null when its
// own fields are unchanged.
export const REVISION_SDK_CONNECTION_DIFF_CONFIG: RevisionDiffConfig<SDKConnectionRevisionSnapshot> =
  {
    // Rows skip a setting the newer side lacks, so fill both sides first.
    normalizeSnapshot: snapshotWithAbsentSettings,
    behindLiveView: (snapshot) =>
      isCloud() ? snapshot : withoutProxySettings(snapshot),
    proposedStateFor: draftLandedState,
    sections: [
      ...SDK_CONNECTION_SETTING_GROUPS.map((group) => ({
        label: group.title,
        keys: ["sdkConnection" as const],
        render: (pre: Pre, post: Post) =>
          changeRows(settingChanges(group, preConn(pre), postConn(post))),
        getBadges: SETTING_BADGES[group.id],
      })),
      {
        label: "Webhooks",
        keys: ["sdkWebhooks"],
        render: renderSDKConnectionWebhooks,
        getBadges: getSDKConnectionWebhookBadges,
      },
    ],
  };
