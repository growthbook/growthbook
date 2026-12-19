import { mapValues, pick } from "lodash";
import React, { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import {
  CustomHookInterface,
  CustomHookType,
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
import { Box, Flex, Grid, Kbd } from "@radix-ui/themes";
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
import CodeTextArea from "@/components/Forms/CodeTextArea";
import Checkbox from "@/ui/Checkbox";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import Heading from "@/ui/Heading";
import { DocLink, DocSection } from "@/components/DocLink";
import InlineCode from "@/components/SyntaxHighlighting/InlineCode";
import MarkdownLinks from "@/components/Markdown/MarkdownLinks";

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

// Sample values for what a Feature Flag hook can read beyond the flag. A real
// flag's values come from the server, which builds them as a hook run does.
const featureContextArguments: Record<
  FeatureHookContextArg,
  { description: string; testValue: string }
> = {
  attributes: {
    description:
      "Your organization's targeting attributes, each with the Projects it is available in (an empty list means every Project)",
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
    description:
      "The Saved Groups this flag's rules and its prerequisites' rules use, including nested ones, without their ID lists",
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
    description:
      "Every flag this one depends on, directly or through another prerequisite, with its Projects and its rules' targeting",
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
    description:
      "Every flag that depends on this one, directly or through another flag, with the Projects it is delivered to",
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
    availableArguments: Record<
      string,
      { description: string; testValue: string }
    >;
    example: string;
  }
> = {
  validateConfig: {
    label: "Validate Config",
    availableArguments: {
      config: {
        description:
          "The Config being validated: schema fields, staged value (parsed JSON object), lineage, isHookTarget (is this the Config the hook is pinned to, vs a descendant), and scopedConfig (present only for an environment/project override — its base and the environments/projects it applies to)",
        testValue: stringify(dummyConfig),
      },
    },
    example: `\n// config.value is a parsed object — no JSON.parse needed.\n// Block the save (hard error):\nif ((config.value.maxItems ?? 0) > 100) {\n  throw new Error("maxItems cannot exceed 100");\n}\n\n// Or raise a soft warning the user can acknowledge:\nif (!config.name) {\n  addWarning("Consider naming this config");\n}`,
  },
  validateConfigRevision: {
    label: "Validate Config Revision",
    availableArguments: {
      config: {
        description:
          "The Config's changed content: schema fields, value (parsed JSON object), lineage, isHookTarget (is this the Config the hook is pinned to, vs a descendant), and scopedConfig (present only for an environment/project override — its base and the environments/projects it applies to)",
        testValue: stringify(dummyConfig),
      },
      revision: {
        description:
          "Publish metadata for approval gating (version, status, reviews). The changed content is in `config`.",
        testValue: stringify(dummyConfigRevision),
      },
    },
    example: `\n// config.value is a parsed object — no JSON.parse needed.\n// Block the publish (hard error):\nif ((config.value.maxItems ?? 0) > 100) {\n  throw new Error("maxItems cannot exceed 100");\n}\n\n// Gate on approval policy:\nif (revision) {\n  const approvals = (revision.reviews || []).filter(r => r.status === "approved");\n  if (!approvals.some(r => r.userId === "key_abc123")) {\n    throw new Error("Requires release-bot approval");\n  }\n}`,
  },
  validateFeature: {
    label: "Validate Feature",
    availableArguments: {
      feature: {
        description: "The feature object being validated",
        testValue: stringify(dummyFeature),
      },
      ...featureContextArguments,
    },
    example: `\n// Block the save (hard error):\nif (!feature.description) {\n  throw new Error("Feature must have a description");\n}\n\n// Or raise a soft warning the user can acknowledge:\nif (feature.tags.length === 0) {\n  addWarning("Consider adding at least one tag");\n}`,
  },
  validateFeatureRevision: {
    label: "Validate Feature Revision",
    availableArguments: {
      feature: {
        description: "The feature object the revision belongs to",
        testValue: stringify(dummyFeature),
      },
      revision: {
        description: "The feature revision being validated",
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
    availableArguments: {
      experiment: {
        description: "The experiment being created or updated",
        testValue: stringify(dummyExperiment),
      },
    },
    example: `\n// Block the save (hard error):\nconst attributes = experiment.customFields?.contextualAttributes || [];\nif (!attributes.length) {\n  throw new Error("Select at least one contextual attribute");\n}\n\n// Or raise a soft warning the user can acknowledge:\nif (!experiment.hypothesis) {\n  addWarning("Consider adding a hypothesis");\n}`,
  },
  validateSdkConnection: {
    label: "Validate SDK Connection",
    availableArguments: {
      sdkConnection: {
        description:
          "The SDK Connection's settings as the change leaves them. Keys and other secrets are left out",
        testValue: stringify(dummySdkConnectionArgs.sdkConnection),
      },
      sdkWebhooks: {
        description:
          "The SDK Connection's webhooks as the change leaves them. A secret referenced in a header or endpoint stays as written",
        testValue: stringify(dummySdkConnectionArgs.sdkWebhooks),
      },
    },
    example: `\n// Block the save (hard error):\nif (sdkConnection.environment === "production" && !sdkConnection.encryptPayload) {\n  throw new Error("Production SDK Connections must encrypt their payload");\n}\n\n// Or raise a soft warning the user can acknowledge:\nif (sdkWebhooks.some((webhook) => !webhook.endpoint.startsWith("https://"))) {\n  addWarning("Webhooks should use HTTPS");\n}`,
  },
  validateSdkConnectionRevision: {
    label: "Validate SDK Connection Revision",
    availableArguments: {
      sdkConnection: {
        description:
          "The live SDK Connection's settings, before this revision is published. Keys and other secrets are left out",
        testValue: stringify(dummySdkConnectionArgs.sdkConnection),
      },
      sdkWebhooks: {
        description: "The live SDK Connection's webhooks",
        testValue: stringify(dummySdkConnectionArgs.sdkWebhooks),
      },
      revision: {
        description:
          "The revision being written: what it proposes (`sdkConnection`, `sdkWebhooks`) and where it stands (version, status, author, reviews)",
        testValue: stringify({
          ...dummySdkConnectionRevision,
          ...dummySdkConnectionArgs,
        }),
      },
    },
    example: `\n// Block staging a change (hard error):\nif (revision.sdkConnection.environment !== sdkConnection.environment) {\n  throw new Error("An SDK Connection cannot be moved to another environment");\n}\n\n// Gate on approval policy:\nconst approvals = (revision.reviews || []).filter(r => r.status === "approved");\nif (revision.status === "approved" && !approvals.some(r => r.userId === "key_abc123")) {\n  throw new Error("Requires release-bot approval");\n}`,
  },
};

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
    .map(([value, { label }]) => ({ value, label }));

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

  // The flag whose real values fill the test arguments: the one this modal is
  // scoped to, or the one picked. A revision hook reads the draft being viewed.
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
            ? { originalFunctionArgs: parseArgs(priorTestValues) }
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
    padding: "var(--space-3)",
    marginBottom: 0,
  };
  return (
    <ModalStandard
      header={current?.id ? "Edit Custom Hook" : "Add Custom Hook"}
      close={close}
      open={true}
      size="max"
      fillOnPhone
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
      <Grid columns={{ initial: "1", md: "2" }} gapX="7" gapY="6" align="start">
        <Flex direction="column" gap="6">
          <Flex direction="column" gap="4">
            <Field
              label="Name"
              required
              {...form.register("name")}
              containerStyle={flush}
            />
            <SelectField
              label="Hook Type"
              required
              options={hookTypeOptions}
              value={hookType}
              onChange={(value) => {
                form.setValue("hook", value as CustomHookType);
                setTestValues(initialTestValues(value as CustomHookType));
                setPriorTestValues(initialTestValues(value as CustomHookType));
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
            {!scope && (
              <MultiSelectField
                label={"Projects"}
                placeholder="All Projects"
                value={form.watch("projects") || []}
                options={projectOptions}
                onChange={(v) => form.setValue("projects", v)}
                customClassName="label-overflow-ellipsis"
                helpText="Only run this hook for selected projects"
                containerStyle={flush}
              />
            )}
            {scope === "config" && (
              <Callout status="info">
                This hook applies to {config?.key} and all of its descendant
                configs.
              </Callout>
            )}
          </Flex>

          <Flex direction="column" gap="4">
            <Box>
              <strong>Available Variables</strong>
              <ul style={flush}>
                {Object.entries(hookTypeData?.availableArguments).map(
                  ([arg, { description }]) => (
                    <li key={arg}>
                      <strong>{arg}</strong>: {description}
                    </li>
                  ),
                )}
              </ul>
            </Box>

            <Callout status="info">
              <Flex align="baseline" wrap="wrap" gapX="2">
                <Text as="span">Call</Text>
                <InlineCode
                  language="javascript"
                  code="throw new Error('...')"
                />{" "}
                <Text>to block the action, or</Text>
                <InlineCode
                  language="javascript"
                  code="addWarning('...')"
                />{" "}
                <Text>
                  for a soft warning the user can acknowledge and override.
                </Text>
              </Flex>
            </Callout>

            <Box>
              <CodeTextArea
                language="javascript"
                label="JavaScript code"
                required
                value={form.watch("code")}
                setValue={(value) => form.setValue("code", value)}
                placeholder="// Your validation logic (throw to block, addWarning to warn)"
                onCtrlEnter={runTest}
                containerStyle={flush}
                showCopyButton
                showFullscreenButton
              />
              <Text as="div" size="sm" color="text-low" mt="1">
                Need a starting point? See an{" "}
                <DocLink docSection={exampleDocSection}>
                  example {customHookEntityNoun[hookEntityType[hookType]]} hook
                </DocLink>
                .
              </Text>
            </Box>
          </Flex>

          <Checkbox
            label="Incremental Changes Only"
            value={form.watch("incrementalChangesOnly") ?? true}
            setValue={(value) => form.setValue("incrementalChangesOnly", value)}
            description="Ignore this hook if the same error was already present before attempting to save."
          />
        </Flex>
        <Flex direction="column" gap="4">
          <Heading as="h3" size="lg" mb="0">
            Test Your Hook
          </Heading>
          {showFeaturePicker && (
            <SelectField
              label="Prefill from a Feature Flag"
              initialOption="Use the sample values"
              value={prefillFeatureId}
              onChange={prefillFromFeature}
              options={featuresList.map((f) => ({ label: f.id, value: f.id }))}
              containerStyle={flush}
            />
          )}
          {loadsFeatureContext && featureContextError && (
            <Callout status="error">
              Couldn&apos;t load this Feature Flag&apos;s attributes, Saved
              Groups, prerequisites and dependents, so their sample values are
              shown instead
            </Callout>
          )}
          {Object.keys(hookTypeData?.availableArguments).map((arg) => (
            <CodeTextArea
              language="json"
              key={arg}
              label={arg}
              required
              value={testValues[arg] || ""}
              setValue={(value) =>
                setTestValues((existing) => ({
                  ...existing,
                  [arg]: value,
                }))
              }
              onCtrlEnter={runTest}
              maxLines={8}
              showCopyButton
              showFullscreenButton
              containerStyle={flush}
            />
          ))}
          {incrementalChangesOnly && (
            <>
              <Text as="div" size="sm" color="text-low">
                Incremental Changes Only also runs the hook against the state
                before the change. Edit the values above to represent the
                change; anything this hook reports for both states is suppressed
                on a real save.
              </Text>
              {Object.keys(hookTypeData?.availableArguments).map((arg) => (
                <CodeTextArea
                  language="json"
                  key={`prior-${arg}`}
                  label={`${arg} (before the change)`}
                  required
                  value={priorTestValues[arg] || ""}
                  setValue={(value) =>
                    setPriorTestValues((existing) => ({
                      ...existing,
                      [arg]: value,
                    }))
                  }
                  onCtrlEnter={runTest}
                  maxLines={8}
                  showCopyButton
                  showFullscreenButton
                  containerStyle={flush}
                />
              ))}
            </>
          )}
          <Box>
            <Button
              onClick={runTest}
              disabled={!form.watch("code") || featureContextLoading}
              variant="outline"
            >
              <Flex align="center" gap="3">
                <Text>Run Test</Text>
                <Kbd size="1">{modKey} + Enter</Kbd>
              </Flex>
            </Button>
          </Box>
          {testResult.status === "success" && !testResult.warnings?.length && (
            <Callout status="success">Success!</Callout>
          )}
          {testResult.status === "error" && (
            <Callout status="error">Error!</Callout>
          )}
          {testResult.warnings && testResult.warnings.length > 0 && (
            <Flex direction="column" gap="2">
              <strong>Warnings:</strong>
              {testResult.warnings.map((w, i) => (
                <Callout key={i} status="warning">
                  <MarkdownLinks text={w} />
                </Callout>
              ))}
            </Flex>
          )}
          {testResult.suppressed && (
            <Flex direction="column" gap="2">
              <strong>Suppressed by Incremental Changes Only:</strong>
              {[
                ...(testResult.suppressed.error
                  ? [testResult.suppressed.error]
                  : []),
                ...(testResult.suppressed.warnings ?? []),
              ].map((m, i) => (
                <Callout key={i} status="info">
                  <MarkdownLinks text={m} />
                </Callout>
              ))}
            </Flex>
          )}
          {testResult.returnVal && (
            <Box>
              <strong>Return Value:</strong>
              <pre className="bg-light" style={preStyle}>
                {testResult.returnVal}
              </pre>
            </Box>
          )}
          {testResult.error && (
            <Box>
              <strong>Error:</strong>
              <pre className="bg-light" style={preStyle}>
                <MarkdownLinks text={testResult.error} />
              </pre>
            </Box>
          )}
          {testResult.log && (
            <Box>
              <strong>Log:</strong>
              <pre
                className="bg-light"
                style={{
                  ...preStyle,
                  whiteSpace: "pre-wrap",
                  maxHeight: 200,
                  overflowY: "auto",
                }}
              >
                {testResult.log}
              </pre>
            </Box>
          )}
        </Flex>
      </Grid>
    </ModalStandard>
  );
}
