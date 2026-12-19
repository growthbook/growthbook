import { mapValues, pick } from "lodash";
import React, {
  ComponentProps,
  CSSProperties,
  ReactNode,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useForm } from "react-hook-form";
import {
  CustomHookInterface,
  CustomHookType,
  FEATURE_HOOK_CONTEXT_ARGS,
  FeatureHookContextArg,
  HOOK_REVISION_FIELDS,
  SDKConnectionRevisionSnapshot,
  customHookEntityNoun,
  sdkConnectionHookArgs,
  hookEntityType,
} from "shared/validators";
import { CreateProps } from "shared/types/base-model";
import {
  Revision,
  applyTopLevelPatchOps,
  coauthorIds,
  toHookReviewerVerdicts,
} from "shared/enterprise";
import { teamsForMember } from "shared/permissions";
import { Box, Flex, Kbd } from "@radix-ui/themes";
import { PiInfo, PiPlayFill } from "react-icons/pi";
import stringify from "json-stringify-pretty-compact";
import { FeatureInterface } from "shared/types/feature";
import { FeatureRevisionInterface } from "shared/types/feature-revision";
import {
  ExperimentInterface,
  ExperimentInterfaceStringDates,
} from "shared/types/experiment";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import { useFeaturesList } from "@/services/features";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import Field from "@/components/Forms/Field";
import SelectField from "@/components/Forms/SelectField";
import useProjectOptions from "@/hooks/useProjectOptions";
import useApi from "@/hooks/useApi";
import MultiSelectField from "@/ui/MultiSelectField";
import CodeTextArea, { HEADER_HEIGHT } from "@/components/Forms/CodeTextArea";
import { hookFieldCompletions } from "@/components/CustomHooks/hookFieldCompletions";
import HookReference from "@/components/CustomHooks/HookReference";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import {
  GripResizeHandle,
  Panel,
  PanelGroup,
} from "@/components/ResizablePanels";
import { PHONE_QUERY } from "@/components/Layout/constants";
import useMediaQuery from "@/hooks/useMediaQuery";
import ScrollArea from "@/ui/ScrollArea";
import SegmentedControl from "@/ui/SegmentedControl";
import { Tabs, TabsList, TabsTrigger } from "@/ui/Tabs";
import Tooltip from "@/ui/Tooltip";
import Checkbox from "@/ui/Checkbox";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import { CODE_FONT_SIZE } from "@/components/SyntaxHighlighting/codeTheme";
import { DocLink, DocSection } from "@/components/DocLink";
import MarkdownLinks from "@/components/Markdown/MarkdownLinks";
import styles from "./CustomHookModal.module.scss";

// Per-hook-type example section in the Custom Hooks docs.
const EXAMPLE_DOC_SECTIONS: Record<CustomHookType, DocSection> = {
  validateFeature: "customHooks#validatefeature",
  validateFeatureRevision: "customHooks#validatefeaturerevision",
  validateConfig: "customHooks#validateconfig",
  validateConfigRevision: "customHooks#validateconfigrevision",
  validateExperiment: "customHooks#validateexperiment",
  validateSdkConnection: "customHooks#validatesdkconnection",
  validateSdkConnectionRevision: "customHooks#validatesdkconnectionrevision",
};

const dummyFeature: FeatureInterface = {
  id: "new-feature",
  organization: "org_abc123",
  dateCreated: new Date(),
  dateUpdated: new Date(),
  description: "My new feature",
  valueType: "boolean",
  defaultValue: "false",
  tags: [],
  environmentSettings: {
    production: {
      enabled: true,
    },
  },
  rules: [],
  archived: false,
  owner: "",
  project: "",
  version: 1,
  prerequisites: [],
  customFields: {},
};
const dummyRevision: FeatureRevisionInterface = {
  organization: "org_abc123",
  featureId: "new-feature",
  dateCreated: new Date(),
  dateUpdated: new Date(),
  version: 2,
  baseVersion: 1,
  comment: "",
  createdBy: {
    type: "dashboard",
    id: "user_123",
    name: "User",
    email: "user@example.com",
  },
  defaultValue: "false",
  status: "approved",
  rules: [],
  datePublished: null,
  publishedBy: null,
  reviews: [
    {
      userId: "user_456",
      user: {
        type: "dashboard",
        id: "user_456",
        name: "Reviewer",
        email: "reviewer@example.com",
      },
      status: "approved",
      timestamp: new Date(),
    },
    {
      userId: "key_abc123",
      user: { type: "api_key", apiKey: "key_abc123" },
      status: "approved",
      timestamp: new Date(),
    },
  ],
};
const dummyExperiment: ExperimentInterface = {
  id: "exp_abc123",
  uid: "abc123",
  organization: "org_abc123",
  trackingKey: "my-experiment",
  name: "My Experiment",
  project: "",
  status: "draft",
  hypothesis: "",
  description: "",
  tags: [],
  owner: "user@example.com",
  dateCreated: new Date("2024-01-15T00:00:00.000Z"),
  dateUpdated: new Date("2024-01-15T00:00:00.000Z"),
  archived: false,
  autoSnapshots: false,
  hashAttribute: "id",
  hashVersion: 2,
  variations: [
    { id: "v0", key: "0", name: "Control", screenshots: [] },
    { id: "v1", key: "1", name: "Variation 1", screenshots: [] },
  ],
  phases: [],
  datasource: "",
  exposureQueryId: "",
  goalMetrics: [],
  secondaryMetrics: [],
  guardrailMetrics: [],
  decisionFrameworkSettings: {},
  implementation: "code",
  autoAssign: false,
  previewURL: "",
  targetURLRegex: "",
  releasedVariationId: "",
  customFields: {
    contextualAttributes: ["checkout", "mobile"],
    jiraTicket: "PROJ-123",
  },
};

const featureContextArguments: Record<
  FeatureHookContextArg,
  { description: string; details?: string; testValue: string }
> = {
  attributes: {
    description: "Your organization's targeting attributes",
    details:
      "Each lists the Projects it is available in; an empty list means every Project",
    testValue: stringify([
      { property: "id", datatype: "string", projects: [], archived: false },
      {
        property: "appVersion",
        datatype: "string",
        projects: ["prj_desktop"],
        archived: false,
      },
    ]),
  },
  savedGroups: {
    description: "Saved Groups this Feature Flag's rules use",
    details:
      "Includes the ones its prerequisites' rules use and nested Saved Groups. ID lists are left out",
    testValue: stringify([
      {
        id: "grp_beta",
        groupName: "Beta users",
        type: "condition",
        condition: '{"appVersion":{"$vgte":"2.0.0"}}',
        projects: [],
      },
    ]),
  },
  prerequisites: {
    description: "Every Feature Flag this one depends on",
    details:
      "Directly or through another prerequisite, each with its Projects and its rules' targeting",
    testValue: stringify([
      {
        id: "parent-flag",
        project: "prj_web",
        targetingProjects: ["prj_desktop"],
        targetingAllProjects: false,
        archived: false,
        prerequisites: [],
        rules: [
          {
            id: "fr_abc123",
            type: "force",
            description: "",
            enabled: true,
            allEnvironments: true,
            allProjects: true,
            condition: '{"appVersion":{"$vgte":"2.0.0"}}',
            savedGroups: [{ match: "any", ids: ["grp_beta"] }],
          },
        ],
      },
    ]),
  },
  dependents: {
    description: "Every Feature Flag that depends on this one",
    details:
      "Directly or through another Feature Flag, each with the Projects it is delivered to",
    testValue: stringify([
      {
        id: "child-flag",
        project: "prj_desktop",
        targetingProjects: [],
        targetingAllProjects: false,
      },
    ]),
  },
};

// Parse a JSON string for the test prefill; leave non-JSON text as-is.
const parseJSON = (v: unknown): unknown => {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
};

const dummyConfig = {
  key: "checkout_limits",
  name: "Checkout limits",
  project: "",
  // Hooks receive `value` as a parsed object, so the sample shows it as one.
  value: { maxItems: 50, currency: "USD" },
  schema: {
    type: "object",
    fields: [
      {
        key: "maxItems",
        type: "integer",
        required: true,
        default: "10",
        description: "Max items allowed in a cart",
        enum: [],
      },
      {
        key: "currency",
        type: "string",
        required: true,
        default: "USD",
        description: "",
        enum: [],
      },
    ],
  },
  extensible: true,
  lineage: {
    ancestors: ["base_limits"],
    descendants: [],
    hasParent: true,
    hasChildren: false,
    isRoot: false,
    isLeaf: true,
  },
  // Whether this config is the one the hook is pinned to, vs a descendant it
  // also runs on. `hookTargetKey` is the pinned config (null for project hooks).
  hookTargetKey: "checkout_limits",
  isHookTarget: true,
  // Present only when the config is an environment/project override ("flavor")
  // of another config — its base and the scope it applies to. A plain config
  // omits this. Shown here so env-aware validation can be tested; delete it to
  // simulate a non-override config.
  scopedConfig: {
    parent: "base_limits",
    environments: ["production"],
  },
};
// Mirrors what production hands the hook: reviews as reviewer verdicts
// ({ userId, user, status, timestamp, teams }) and the author resolved the
// same way — not the raw stored rows.
const dummyConfigRevision = {
  version: 3,
  status: "approved",
  comment: "Raise the checkout item limit",
  authorId: "user_123",
  contributors: ["user_123"],
  author: {
    userId: "user_123",
    user: {
      type: "dashboard",
      id: "user_123",
      name: "Dana Author",
      email: "dana@example.com",
    },
    teams: [{ id: "team_checkout", name: "Checkout" }],
  },
  coauthors: [],
  reviews: [
    {
      userId: "user_456",
      user: {
        type: "dashboard",
        id: "user_456",
        name: "Riley Reviewer",
        email: "riley@example.com",
      },
      status: "approved",
      timestamp: new Date(),
      teams: [{ id: "team_payments", name: "Payments" }],
    },
    {
      userId: "key_abc123",
      user: { type: "api_key", apiKey: "key_abc123" },
      status: "approved",
      timestamp: new Date(),
      teams: [],
    },
  ],
};

const dummySdkConnection: SDKConnectionRevisionSnapshot = {
  sdkConnection: {
    id: "sdk_abc123",
    organization: "org_abc123",
    name: "Web app",
    languages: ["javascript"],
    sdkVersion: "1.6.0",
    environment: "production",
    projects: [],
    encryptPayload: false,
    hashSecureAttributes: false,
    includeVisualExperiments: false,
    includeDraftExperiments: false,
    includeDraftExperimentRefs: false,
    includeExperimentNames: false,
    includeRedirectExperiments: false,
    includeRuleIds: false,
    includeProjectIdInMetadata: false,
    includeCustomFieldsInMetadata: false,
    allowedCustomFieldsInMetadata: [],
    includeTagsInMetadata: false,
    remoteEvalEnabled: false,
    savedGroupFormat: "inline",
    includeReferencedPrerequisites: true,
    proxyEnabled: false,
    proxyHost: "",
    archived: false,
  },
  sdkWebhooks: [
    {
      id: "wh_abc123",
      name: "Purge CDN",
      endpoint: "https://example.com/purge",
      httpMethod: "POST",
      headers: '{"Authorization":"Bearer {{ CDN_TOKEN }}"}',
      payloadFormat: "standard",
      timeoutSeconds: 10,
    },
  ],
};
const dummySdkConnectionArgs = sdkConnectionHookArgs(dummySdkConnection);

const dummySdkConnectionRevision = {
  ...dummyConfigRevision,
  title: "Include rule ids",
  comment: "Needed to debug targeting in production",
};

export const hookTypes: Record<
  CustomHookType,
  {
    label: string;
    runsWhen: string;
    availableArguments: Record<
      string,
      { description: string; details?: string; testValue: string }
    >;
    example: string;
  }
> = {
  validateConfig: {
    label: "Validate Config",
    runsWhen: "Runs when a Config is created or updated",
    availableArguments: {
      config: {
        description: "The Config being validated",
        details:
          "Schema fields, staged value (a parsed JSON object) and lineage. isHookTarget says whether this is the Config the hook is pinned to or a descendant. scopedConfig is present only for an environment or Project override, with its base and the environments and Projects it applies to",
        testValue: stringify(dummyConfig),
      },
    },
    example: `\n// config.value is a parsed object — no JSON.parse needed.\n// Block the save (hard error):\nif ((config.value.maxItems ?? 0) > 100) {\n  throw new Error("maxItems cannot exceed 100");\n}\n\n// Or raise a soft warning the user can acknowledge:\nif (!config.name) {\n  addWarning("Consider naming this config");\n}`,
  },
  validateConfigRevision: {
    label: "Validate Config Revision",
    runsWhen:
      "Runs before every Config publish, including scheduled and automatic ones",
    availableArguments: {
      config: {
        description: "The Config's changed content",
        details:
          "Schema fields, value (a parsed JSON object) and lineage. isHookTarget says whether this is the Config the hook is pinned to or a descendant. scopedConfig is present only for an environment or Project override, with its base and the environments and Projects it applies to",
        testValue: stringify(dummyConfig),
      },
      revision: {
        description: "Publish metadata for approval gating",
        details:
          "Version, status and reviews. The changed content is in `config`",
        testValue: stringify(dummyConfigRevision),
      },
    },
    example: `\n// config.value is a parsed object — no JSON.parse needed.\n// Block the publish (hard error):\nif ((config.value.maxItems ?? 0) > 100) {\n  throw new Error("maxItems cannot exceed 100");\n}\n\n// Gate on approval policy:\nif (revision) {\n  const approvals = (revision.reviews || []).filter(r => r.status === "approved");\n  if (!approvals.some(r => r.userId === "key_abc123")) {\n    throw new Error("Requires release-bot approval");\n  }\n}`,
  },
  validateFeature: {
    label: "Validate Feature",
    runsWhen:
      "Runs when a Feature Flag is created or published; draft changes are checked by Validate Feature Revision",
    availableArguments: {
      feature: {
        description: "The Feature Flag being validated",
        testValue: stringify(dummyFeature),
      },
      ...featureContextArguments,
    },
    example: `\n// Block the save (hard error):\nif (!feature.description) {\n  throw new Error("Feature must have a description");\n}\n\n// Or raise a soft warning the user can acknowledge:\nif (feature.tags.length === 0) {\n  addWarning("Consider adding at least one tag");\n}`,
  },
  validateFeatureRevision: {
    label: "Validate Feature Revision",
    runsWhen:
      "Runs each time a Feature Flag revision is created or updated, including saves to a draft",
    availableArguments: {
      feature: {
        description: "The Feature Flag the revision belongs to",
        testValue: stringify(dummyFeature),
      },
      revision: {
        description: "The Feature Flag revision being validated",
        // As production delivers it: reviewer verdicts carry teams, and the
        // author/coauthors arrive resolved (see withHookRevisionContext).
        testValue: stringify({
          ...dummyRevision,
          author: {
            userId: "user_123",
            user: {
              type: "dashboard",
              id: "user_123",
              name: "User",
              email: "user@example.com",
            },
            teams: [{ id: "team_checkout", name: "Checkout" }],
          },
          coauthors: [],
          reviews: (dummyRevision.reviews ?? []).map((r) => ({
            ...r,
            teams:
              r.userId === "user_456"
                ? [{ id: "team_payments", name: "Payments" }]
                : [],
          })),
        }),
      },
      ...featureContextArguments,
    },
    example: `\n// Block the save (hard error):\nconst inProduction = (rule) => rule.allEnvironments || (rule.environments || []).includes("production");\nif (!revision.rules.some(inProduction)) {\n  throw new Error("At least one production rule is required");\n}\n\n// Or raise a soft warning the user can acknowledge:\nif (!revision.comment) {\n  addWarning("Consider adding a comment describing this change");\n}`,
  },
  validateExperiment: {
    label: "Validate Experiment",
    runsWhen: "Runs when an Experiment is created, edited, started or stopped",
    availableArguments: {
      experiment: {
        description: "The Experiment being created or updated",
        testValue: stringify(dummyExperiment),
      },
    },
    example: `\n// Block the save (hard error):\nconst attributes = experiment.customFields?.contextualAttributes || [];\nif (!attributes.length) {\n  throw new Error("Select at least one contextual attribute");\n}\n\n// Or raise a soft warning the user can acknowledge:\nif (!experiment.hypothesis) {\n  addWarning("Consider adding a hypothesis");\n}`,
  },
  validateSdkConnection: {
    label: "Validate SDK Connection",
    runsWhen:
      "Runs when an SDK Connection is created, saved directly or published; draft changes are checked by Validate SDK Connection Revision",
    availableArguments: {
      sdkConnection: {
        description: "The SDK Connection's settings after the change",
        details: "Keys and other secrets are left out",
        testValue: stringify(dummySdkConnectionArgs.sdkConnection),
      },
      sdkWebhooks: {
        description: "The SDK Connection's webhooks after the change",
        details: "A secret referenced in a header or endpoint stays as written",
        testValue: stringify(dummySdkConnectionArgs.sdkWebhooks),
      },
    },
    example: `\n// Block the save (hard error):\nif (sdkConnection.environment === "production" && !sdkConnection.encryptPayload) {\n  throw new Error("Production SDK Connections must encrypt their payload");\n}\n\n// Or raise a soft warning the user can acknowledge:\nif (sdkWebhooks.some((webhook) => !webhook.endpoint.startsWith("https://"))) {\n  addWarning("Webhooks should use HTTPS");\n}`,
  },
  validateSdkConnectionRevision: {
    label: "Validate SDK Connection Revision",
    runsWhen:
      "Runs on every save to an SDK Connection draft, and again when it is published",
    availableArguments: {
      sdkConnection: {
        description: "The live SDK Connection's settings",
        details:
          "As they are before this revision is published. Keys and other secrets are left out",
        testValue: stringify(dummySdkConnectionArgs.sdkConnection),
      },
      sdkWebhooks: {
        description: "The live SDK Connection's webhooks",
        testValue: stringify(dummySdkConnectionArgs.sdkWebhooks),
      },
      revision: {
        description: "The revision being written",
        details:
          "What it proposes (`sdkConnection`, `sdkWebhooks`) and where it stands (version, status, author, reviews)",
        testValue: stringify({
          ...dummySdkConnectionRevision,
          ...dummySdkConnectionArgs,
        }),
      },
    },
    example: `\n// Block staging a change (hard error):\nif (revision.sdkConnection.environment !== sdkConnection.environment) {\n  throw new Error("An SDK Connection cannot be moved to another environment");\n}\n\n// Gate on approval policy:\nconst approvals = (revision.reviews || []).filter(r => r.status === "approved");\nif (revision.status === "approved" && !approvals.some(r => r.userId === "key_abc123")) {\n  throw new Error("Requires release-bot approval");\n}`,
  },
};

const PANE_HEIGHT = { height: "100%" };
const MODAL_GUTTER = "var(--modal-gutter)";
const REFERENCE_WIDTH = "220px";
// Field labels take the reference column's width, so fields start at the editor.
const FIELD_LABEL_WIDTH = {
  "--setup-label-width": REFERENCE_WIDTH,
} as CSSProperties;
const CONTEXT_PANE = { flex: "2 1 0", minHeight: 0 };
const RESULTS_PANE = {
  flex: "1 1 0",
  minHeight: 0,
  borderTop: "1px solid var(--gray-a5)",
};
// minWidth lets the panel shrink past its content, as a clipped one would.
const UNCLIPPED = { overflow: "visible", minWidth: 0 };
type TestState = "after" | "before";
// A save loads these once, so a hook sees the same value for both states.
const SAME_IN_BOTH_STATES: readonly string[] = ["attributes", "dependents"];
const TEST_STATE_OPTIONS: { value: TestState; label: string }[] = [
  { value: "after", label: "After" },
  { value: "before", label: "Before" },
];
const FILL_REST = { flex: 1, minHeight: 0 };
const REFERENCE_FRAME = {
  border: "1px solid var(--gray-a7)",
  borderRadius: "var(--radius-2)",
};
const FILL_COLUMN: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  flex: 1,
  minHeight: 0,
  marginBottom: 0,
};

// The pane clips a wider menu; !important beats WindowBoundMenu's inline width.
const MENU_AT_FIELD_WIDTH: ComponentProps<
  typeof SelectField
>["containerStyles"] = {
  menu: (styles) => ({ ...styles, maxWidth: "100% !important" }),
};

function formatHookTypeOption(
  option: { label: string; tooltip?: ReactNode },
  meta: { context: string },
) {
  if (meta.context === "value") return <>{option.label}</>;
  return (
    <Flex direction="column" style={{ lineHeight: 1.3, whiteSpace: "normal" }}>
      <span>{option.label}</span>
      <Text size="sm" color="text-low">
        {option.tooltip}
      </Text>
    </Flex>
  );
}

function HookModalColumns({
  editor,
  context,
  results,
}: {
  editor: ReactNode;
  context: ReactNode;
  results: ReactNode;
}) {
  const phone = useMediaQuery(PHONE_QUERY);
  if (phone) {
    return (
      <ScrollArea style={PANE_HEIGHT}>
        <Flex direction="column" gap="6" px={MODAL_GUTTER} pt="3" pb="5">
          {editor}
          {results}
          {context}
        </Flex>
      </ScrollArea>
    );
  }
  return (
    <PanelGroup direction="horizontal" style={{ flex: 1, minHeight: 0 }}>
      <Panel id="editor" order={1} defaultSize={67} minSize={40}>
        <ScrollArea fill fillMinHeight="480px" style={PANE_HEIGHT}>
          <Flex
            direction="column"
            flexGrow="1"
            minHeight="0"
            pl={MODAL_GUTTER}
            pr="4"
            pt="3"
            pb="4"
          >
            {editor}
          </Flex>
        </ScrollArea>
      </Panel>
      <GripResizeHandle direction="horizontal" />
      <Panel id="context" order={2} minSize={15} style={UNCLIPPED}>
        <Flex direction="column" height="100%">
          <ScrollArea
            fill
            fillMinHeight="280px"
            edgeCue="deep-shadow"
            skipEdges={["top"]}
            className={styles.contextPane}
            style={CONTEXT_PANE}
          >
            <Flex
              direction="column"
              flexGrow="1"
              minHeight="0"
              pl="4"
              pr={MODAL_GUTTER}
              pt="3"
              pb="4"
            >
              {context}
            </Flex>
          </ScrollArea>
          <Box position="relative" style={RESULTS_PANE}>
            <div className={styles.dividerToHandle} />
            <ScrollArea style={PANE_HEIGHT}>
              <Box pl="4" pr={MODAL_GUTTER} pt="3" pb="4">
                {results}
              </Box>
            </ScrollArea>
          </Box>
        </Flex>
      </Panel>
    </PanelGroup>
  );
}

export default function CustomHookModal({
  close,
  current,
  onSave,
  feature,
  experiment,
  revision,
  config,
  sdkConnection,
  sdkConnectionRevision,
}: {
  close: () => void;
  current?: CustomHookInterface;
  onSave?: () => void;
  // When set, scopes the hook to this feature and hides the Projects field.
  feature?: FeatureInterface;
  // When set, scopes the hook to this experiment and hides the Projects field.
  experiment?: ExperimentInterfaceStringDates;
  // Prefills the revision test argument
  revision?: FeatureRevisionInterface;
  // When set, scopes the hook to this config and hides the Projects field.
  // `schema`/`lineage` enrich the test prefill to mirror what hooks receive.
  config?: {
    key: string;
    project?: string;
    name?: string;
    value?: string;
    schema?: unknown;
    lineage?: {
      ancestors: string[];
      descendants: string[];
      hasParent: boolean;
      hasChildren: boolean;
      isRoot: boolean;
      isLeaf: boolean;
    };
  };
  // When set, scopes the hook to this SDK Connection and hides the Projects
  // field. Its settings and webhooks prefill the test arguments.
  sdkConnection?: SDKConnectionRevisionSnapshot;
  // The draft being viewed, which prefills the revision test argument.
  sdkConnectionRevision?: Revision | null;
}) {
  // The entity this modal is scoped to, if any. Drives the hook-type options,
  // the hidden Projects field, and the submit/test scope.
  const entity = feature
    ? { entityType: "feature" as const, entityId: feature.id }
    : experiment
      ? { entityType: "experiment" as const, entityId: experiment.id }
      : config
        ? { entityType: "config" as const, entityId: config.key }
        : sdkConnection
          ? {
              entityType: "sdkConnection" as const,
              entityId: sdkConnection.sdkConnection.id,
            }
          : null;
  const scope = entity?.entityType ?? null;
  const defaultHook: CustomHookType =
    current?.hook ||
    (scope === "config"
      ? "validateConfigRevision"
      : scope === "experiment"
        ? "validateExperiment"
        : scope === "sdkConnection"
          ? "validateSdkConnection"
          : "validateFeature");

  const form = useForm<CreateProps<CustomHookInterface>>({
    defaultValues: {
      name: current?.name || "",
      hook: defaultHook,
      code: current?.code || "",
      projects: current?.projects || [],
      incrementalChangesOnly: current?.incrementalChangesOnly ?? true,
    },
  });

  const { apiCall } = useAuth();

  const projectOptions = useProjectOptions(() => true, current?.projects || []);

  const hookType = form.watch("hook");
  const incrementalChangesOnly = form.watch("incrementalChangesOnly") ?? true;
  const hookTypeData = hookTypes[hookType];
  const exampleDocSection = EXAMPLE_DOC_SECTIONS[hookType];

  // Hook types offered: filtered to the scoped entity's types, else all.
  const hookTypeOptions = Object.entries(hookTypes)
    .filter(([value]) =>
      scope ? hookEntityType[value as CustomHookType] === scope : true,
    )
    .map(([value, { label, runsWhen }]) => ({
      value,
      label,
      tooltip: runsWhen,
    }));

  const sdkConnectionArgs: Record<string, unknown> | null = sdkConnection
    ? sdkConnectionHookArgs(sdkConnection)
    : null;
  // The draft as its hook sees it: its details, its author and reviewers
  // resolved, and what it proposes.
  const { users, teams } = useUser();
  const member = (userId: string) => {
    const found = users.get(userId);
    return {
      user: found
        ? {
            type: "dashboard" as const,
            id: userId,
            name: found.name,
            email: found.email,
          }
        : { type: "api_key" as const, apiKey: userId },
      teams: teamsForMember(
        userId,
        { members: [...users.values()] },
        teams ?? [],
      ),
    };
  };
  const sdkConnectionRevisionArg = sdkConnectionRevision
    ? {
        ...pick(sdkConnectionRevision, HOOK_REVISION_FIELDS),
        author: {
          userId: sdkConnectionRevision.authorId,
          ...member(sdkConnectionRevision.authorId),
        },
        coauthors: coauthorIds(
          sdkConnectionRevision.authorId,
          sdkConnectionRevision.contributors,
        ).map((userId) => ({ userId, ...member(userId) })),
        reviews: toHookReviewerVerdicts(sdkConnectionRevision.reviews, member),
        ...sdkConnectionHookArgs(
          applyTopLevelPatchOps(
            sdkConnectionRevision.target
              .snapshot as SDKConnectionRevisionSnapshot,
            sdkConnectionRevision.target.proposedChanges,
          ),
        ),
      }
    : { ...dummySdkConnectionRevision, ...sdkConnectionArgs };

  const initialTestValues = (h: CustomHookType): Record<string, string> =>
    Object.fromEntries(
      Object.entries(hookTypes[h].availableArguments).map(([k, v]) => [
        k,
        feature && k === "feature"
          ? stringify(feature)
          : experiment && k === "experiment"
            ? stringify(experiment)
            : revision && k === "revision"
              ? stringify(revision)
              : config && k === "config"
                ? // Mirror the runtime shape: parsed value + this config as the
                  // hook's pinned target (a hook created here scopes to it).
                  stringify({
                    ...config,
                    value: parseJSON(config.value),
                    hookTargetKey: config.key,
                    isHookTarget: true,
                  })
                : sdkConnectionArgs && k in sdkConnectionArgs
                  ? stringify(sdkConnectionArgs[k])
                  : sdkConnectionArgs && k === "revision"
                    ? stringify(sdkConnectionRevisionArg)
                    : v.testValue,
      ]),
    );

  const [testValues, setTestValues] = useState<Record<string, string>>(
    initialTestValues(defaultHook),
  );
  // The "before" side of an Incremental Changes Only run. Seeded identically to
  // the proposed state so an author starts from a no-op and edits one side.
  const [priorTestValues, setPriorTestValues] = useState<
    Record<string, string>
  >(initialTestValues(defaultHook));
  const [testResult, setTestResult] = useState<{
    status: "" | "success" | "error";
    returnVal?: string;
    error?: string;
    warnings?: string[];
    log?: string;
    suppressed?: { error?: string; warnings?: string[] };
  }>({ status: "" });

  // A hook created from Settings has no entity in context, so its fixtures are
  // generic samples. Let the author swap in a real one.
  const { features: featuresList } = useFeaturesList();
  const [prefillFeatureId, setPrefillFeatureId] = useState("");
  const showFeaturePicker =
    !feature && "feature" in (hookTypeData?.availableArguments ?? {});

  // An empty id is the "use the sample values" option, which puts the generic
  // fixture back so the picker isn't a one-way door.
  const prefillFromFeature = (id: string) => {
    setPrefillFeatureId(id);
    const picked = featuresList.find((f) => f.id === id);
    const json = picked
      ? stringify(picked)
      : hookTypeData.availableArguments.feature.testValue;
    setTestValues((v) => ({ ...v, feature: json }));
    setPriorTestValues((v) => ({ ...v, feature: json }));
  };

  const contextFeatureId = feature?.id ?? prefillFeatureId;
  const contextVersion =
    feature && hookType === "validateFeatureRevision"
      ? revision?.version
      : undefined;
  const hasFeatureContext = hookEntityType[hookType] === "feature";
  const loadsFeatureContext = hasFeatureContext && !!contextFeatureId;
  const { data: featureContext, error: featureContextError } = useApi<{
    context: Record<string, unknown>;
  }>(
    `/custom-hooks/feature-context/${encodeURIComponent(contextFeatureId)}${
      contextVersion ? `?version=${contextVersion}` : ""
    }`,
    { shouldRun: () => loadsFeatureContext, autoRevalidate: false },
  );
  const featureContextLoading =
    loadsFeatureContext && !featureContext && !featureContextError;
  useEffect(() => {
    if (!hasFeatureContext || featureContextLoading) return;
    const values = featureContext
      ? mapValues(featureContext.context, (value) => stringify(value))
      : mapValues(featureContextArguments, (a) => a.testValue);
    setTestValues((v) => ({ ...v, ...values }));
    setPriorTestValues((v) => ({ ...v, ...values }));
  }, [hasFeatureContext, featureContextLoading, featureContext, hookType]);

  const parseArgs = (values: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(values).map(([k, v]) => {
        try {
          return [k, JSON.parse(v)];
        } catch (e) {
          return [k, v];
        }
      }),
    );

  const argNames = Object.keys(hookTypeData?.availableArguments ?? {});
  const isContextArg = (arg: string) =>
    (FEATURE_HOOK_CONTEXT_ARGS as readonly string[]).includes(arg);
  const entityArgs = argNames.filter((arg) => !isContextArg(arg));
  const contextArgs = argNames.filter(isContextArg);
  const testArgs = [...entityArgs, ...contextArgs];
  const [chosenTestArg, setChosenTestArg] = useState<string | null>(null);
  const shownTestArg =
    chosenTestArg !== null && testArgs.includes(chosenTestArg)
      ? chosenTestArg
      : testArgs[0];
  const [chosenTestState, setChosenTestState] = useState<TestState>("after");

  const codeCompletions = useMemo(
    () => hookFieldCompletions(testValues, ["addWarning"]),
    [testValues],
  );

  const runTest = async () => {
    if (featureContextLoading) return;
    try {
      const res = await apiCall<{
        success: boolean;
        returnVal?: string;
        error?: string;
        warnings?: string[];
        log?: string;
        suppressed?: { error?: string; warnings?: string[] };
      }>("/custom-hooks/test", {
        method: "POST",
        body: JSON.stringify({
          functionBody: form.getValues("code"),
          functionArgs: parseArgs(testValues),
          ...(incrementalChangesOnly
            ? {
                originalFunctionArgs: parseArgs({
                  ...priorTestValues,
                  ...Object.fromEntries(
                    SAME_IN_BOTH_STATES.filter((arg) => arg in testValues).map(
                      (arg) => [arg, testValues[arg]],
                    ),
                  ),
                }),
              }
            : {}),
          ...entity,
        }),
      });
      setTestResult({
        status: res.success ? "success" : "error",
        returnVal: res.returnVal,
        error: res.error,
        warnings: res.warnings,
        log: res.log,
        suppressed: res.suppressed,
      });
    } catch (e) {
      setTestResult({ status: "error", error: e.message });
    }
  };

  const isMac =
    typeof navigator !== "undefined" && navigator.userAgent.includes("Mac");
  const modKey = isMac ? "⌘" : "Ctrl";

  const flush = { marginBottom: 0 };
  const preStyle = {
    padding: "var(--space-1) var(--space-2)",
    marginBottom: 0,
    fontSize: CODE_FONT_SIZE,
    lineHeight: "19px",
    background: "var(--color-panel-solid)",
    border: "1px solid var(--gray-a7)",
    borderRadius: "var(--radius-2)",
  };

  const hasTwoStates =
    incrementalChangesOnly && !SAME_IN_BOTH_STATES.includes(shownTestArg);
  const testState = hasTwoStates ? chosenTestState : "after";
  const shownValues = testState === "after" ? testValues : priorTestValues;
  const setShownValues =
    testState === "after" ? setTestValues : setPriorTestValues;
  return (
    <ModalStandard
      header={current?.id ? "Edit Custom Hook" : "Add Custom Hook"}
      close={close}
      open={true}
      size="max"
      fillOnPhone
      flushBody
      secondaryAction={
        <Text>
          Need a starting point? See an{" "}
          <DocLink docSection={exampleDocSection}>
            example {customHookEntityNoun[hookEntityType[hookType]]} hook
          </DocLink>
        </Text>
      }
      trackingEventModalType="custom-hooks"
      submit={validatedSubmit(form, async (value) => {
        const body = {
          ...value,
          enabled: current?.enabled ?? true,
          ...(entity ? { projects: [], ...entity } : {}),
        };
        if (current?.id) {
          await apiCall(`/custom-hooks/${current.id}`, {
            method: "PUT",
            body: JSON.stringify(body),
          });
        } else {
          await apiCall("/custom-hooks", {
            method: "POST",
            body: JSON.stringify(body),
          });
        }

        if (onSave) onSave();
      })}
    >
      <HookModalColumns
        results={
          <Flex direction="column" gap="3">
            <Heading as="h3" size="lg" mb="0">
              Test Results
            </Heading>
            {testResult.status === "" && (
              <Text color="text-low">Run a test to see its results here</Text>
            )}
            {testResult.status === "success" &&
              !testResult.warnings?.length && (
                <HelperText status="success">Success</HelperText>
              )}
            {testResult.status === "error" && (
              <HelperText status="error">Error</HelperText>
            )}
            {testResult.warnings && testResult.warnings.length > 0 && (
              <Flex direction="column" gap="1">
                <Text as="div" size="sm" weight="semibold">
                  Warnings
                </Text>
                {testResult.warnings.map((w, i) => (
                  <HelperText key={i} status="warning">
                    <MarkdownLinks text={w} />
                  </HelperText>
                ))}
              </Flex>
            )}
            {testResult.suppressed && (
              <Flex direction="column" gap="1">
                <Text as="div" size="sm" weight="semibold">
                  Suppressed by Incremental Changes Only
                </Text>
                {[
                  ...(testResult.suppressed.error
                    ? [testResult.suppressed.error]
                    : []),
                  ...(testResult.suppressed.warnings ?? []),
                ].map((m, i) => (
                  <HelperText key={i} status="info">
                    <MarkdownLinks text={m} />
                  </HelperText>
                ))}
              </Flex>
            )}
            {testResult.returnVal && (
              <Box>
                <Text as="div" size="sm" weight="semibold">
                  Return Value
                </Text>
                <pre style={preStyle}>{testResult.returnVal}</pre>
              </Box>
            )}
            {testResult.error && (
              <Box>
                <Text as="div" size="sm" weight="semibold">
                  Error
                </Text>
                <pre style={preStyle}>
                  <MarkdownLinks text={testResult.error} />
                </pre>
              </Box>
            )}
            {testResult.log && (
              <Box>
                <Text as="div" size="sm" weight="semibold">
                  Log
                </Text>
                <pre
                  style={{
                    ...preStyle,
                    whiteSpace: "pre-wrap",
                    maxHeight: 120,
                    overflowY: "auto",
                  }}
                >
                  {testResult.log}
                </pre>
              </Box>
            )}
          </Flex>
        }
        editor={
          <Flex direction="column" gap="5" flexGrow="1" minHeight="0">
            <Flex direction="column" gap="4">
              <Box style={FIELD_LABEL_WIDTH}>
                <SetupFieldRow
                  labelWeight="semibold"
                  label="Name"
                  htmlFor="hook-name"
                  content="field"
                  required
                >
                  <Field
                    id="hook-name"
                    size="md"
                    required
                    {...form.register("name")}
                    containerStyle={flush}
                  />
                </SetupFieldRow>
                <SetupFieldRow
                  labelWeight="semibold"
                  label="Hook Type"
                  htmlFor="hook-type"
                  content="field"
                  required
                >
                  <SelectField
                    id="hook-type"
                    size="md"
                    required
                    options={hookTypeOptions}
                    formatOptionLabel={formatHookTypeOption}
                    containerStyles={MENU_AT_FIELD_WIDTH}
                    value={hookType}
                    onChange={(value) => {
                      form.setValue("hook", value as CustomHookType);
                      setTestValues(initialTestValues(value as CustomHookType));
                      setPriorTestValues(
                        initialTestValues(value as CustomHookType),
                      );
                      if (
                        prefillFeatureId &&
                        hookEntityType[value as CustomHookType] === "feature"
                      ) {
                        prefillFromFeature(prefillFeatureId);
                      } else {
                        setPrefillFeatureId("");
                      }
                    }}
                    containerStyle={flush}
                  />
                </SetupFieldRow>
                {!scope && (
                  <SetupFieldRow
                    labelWeight="semibold"
                    label="Projects"
                    htmlFor="hook-projects"
                    content="field"
                  >
                    <MultiSelectField
                      id="hook-projects"
                      size="md"
                      placeholder="All Projects"
                      value={form.watch("projects") || []}
                      options={projectOptions}
                      onChange={(v) => form.setValue("projects", v)}
                      customClassName="label-overflow-ellipsis"
                      helpText="Only run this hook for selected Projects"
                      containerStyle={flush}
                    />
                  </SetupFieldRow>
                )}
                <SetupFieldRow
                  labelWeight="semibold"
                  label="Incremental Changes Only"
                  content="text"
                >
                  <Checkbox
                    label="Ignore this hook if the same error was already present before attempting to save"
                    weight="regular"
                    value={form.watch("incrementalChangesOnly") ?? true}
                    setValue={(value) =>
                      form.setValue("incrementalChangesOnly", value)
                    }
                  />
                </SetupFieldRow>
              </Box>
              {scope === "config" && (
                <Callout status="info">
                  This hook applies to {config?.key} and all of its descendant
                  configs.
                </Callout>
              )}
            </Flex>

            <Flex
              direction={{ initial: "column", sm: "row" }}
              gap="4"
              flexGrow="1"
              minHeight={{ sm: "240px" }}
            >
              <Flex
                direction="column"
                width={{ sm: REFERENCE_WIDTH }}
                height={{ initial: "240px", sm: "auto" }}
                flexShrink="0"
                minHeight="0"
                overflow="hidden"
                style={REFERENCE_FRAME}
              >
                <div
                  className={styles.referenceHeader}
                  style={{ height: HEADER_HEIGHT }}
                >
                  <Text size="sm" weight="semibold" color="text-high">
                    Reference
                  </Text>
                </div>
                <ScrollArea style={FILL_REST}>
                  <Box p="3">
                    <HookReference
                      args={hookTypeData.availableArguments}
                      completions={codeCompletions}
                    />
                  </Box>
                </ScrollArea>
              </Flex>
              <Flex
                direction="column"
                flexGrow="1"
                minWidth="0"
                height={{ initial: "320px", sm: "auto" }}
              >
                <CodeTextArea
                  language="javascript"
                  id="hook-code"
                  required
                  value={form.watch("code")}
                  setValue={(value) => form.setValue("code", value)}
                  placeholder="// Your validation logic (throw to block, addWarning to warn)"
                  completions={codeCompletions}
                  onCtrlEnter={runTest}
                  fullHeight
                  containerStyle={FILL_COLUMN}
                  slimGutter
                  matchValueDisplay
                  showCopyButton
                  showFullscreenButton
                  header={
                    <Flex justify="between" align="center" gap="2">
                      <Text
                        as="label"
                        htmlFor="hook-code"
                        size="sm"
                        weight="semibold"
                        color="text-high"
                        mb="0"
                      >
                        JavaScript code
                      </Text>
                      <Flex align="center" gap="2">
                        <Kbd size="1">{modKey} + Enter</Kbd>
                        <Button
                          size="xs"
                          onClick={runTest}
                          disabled={!form.watch("code")}
                          loading={featureContextLoading}
                          icon={<PiPlayFill />}
                        >
                          Run Test
                        </Button>
                      </Flex>
                    </Flex>
                  }
                />
              </Flex>
            </Flex>
          </Flex>
        }
        context={
          <Flex direction="column" gap="3" flexGrow="1" minHeight="0">
            <Flex align="center" justify="between" gap="3" wrap="wrap">
              <Heading as="h3" size="lg" mb="0" whiteSpace="nowrap">
                Test Values
              </Heading>
              {showFeaturePicker && (
                <Box flexGrow="1" maxWidth="240px" minWidth="120px">
                  <SelectField
                    aria-label="Prefill from a Feature Flag"
                    size="md"
                    initialOption="Sample values"
                    value={prefillFeatureId}
                    onChange={prefillFromFeature}
                    options={featuresList.map((f) => ({
                      label: f.id,
                      value: f.id,
                    }))}
                    containerStyle={flush}
                  />
                </Box>
              )}
            </Flex>
            {loadsFeatureContext && featureContextError && (
              <HelperText status="error">
                Couldn&apos;t load this Feature Flag&apos;s context, so its
                sample values are shown instead
              </HelperText>
            )}
            <Tabs value={shownTestArg} onValueChange={setChosenTestArg}>
              <TabsList size="sm">
                {testArgs.map((arg) => (
                  <TabsTrigger key={arg} value={arg}>
                    {arg}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <Flex
              direction="column"
              flexGrow="1"
              minHeight="0"
              height={{ initial: "280px", sm: "auto" }}
            >
              <CodeTextArea
                language="json"
                key={`${shownTestArg}:${testState}`}
                id="hook-test-value"
                required
                value={shownValues[shownTestArg] || ""}
                setValue={(value) =>
                  setShownValues((existing) => ({
                    ...existing,
                    [shownTestArg]: value,
                  }))
                }
                onCtrlEnter={runTest}
                fullHeight
                containerStyle={FILL_COLUMN}
                slimGutter
                matchValueDisplay
                showCopyButton
                showFullscreenButton
                header={
                  <Flex justify="between" align="center" gap="2">
                    <Flex align="center" gap="1" minWidth="0">
                      <Text
                        as="label"
                        htmlFor="hook-test-value"
                        size="sm"
                        weight="semibold"
                        color="text-high"
                        mb="0"
                        truncate
                      >
                        {shownTestArg}
                      </Text>
                      {hasTwoStates && (
                        <Tooltip content="Incremental Changes Only also runs the hook against the state before the change; anything it reports for both states is suppressed on a real save">
                          <Box
                            flexShrink="0"
                            tabIndex={0}
                            aria-label="About the two states"
                            style={{ lineHeight: 0 }}
                          >
                            <PiInfo size={14} aria-hidden />
                          </Box>
                        </Tooltip>
                      )}
                    </Flex>
                    {hasTwoStates && (
                      <Box flexShrink="0">
                        <SegmentedControl
                          aria-label="Edit the values after or before the change"
                          size="sm"
                          borderless
                          narrow
                          value={testState}
                          setValue={setChosenTestState}
                          options={TEST_STATE_OPTIONS}
                        />
                      </Box>
                    )}
                  </Flex>
                }
              />
            </Flex>
          </Flex>
        }
      />
    </ModalStandard>
  );
}
