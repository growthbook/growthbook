# Permission System

## Overview

GrowthBook uses a three-tier permission system with Global, Project-scoped, and Environment-scoped permissions. Permissions work alongside commercial features - both gates must pass for access.

## Permission Scopes

### Global Permissions

Apply organization-wide, not restricted to projects or environments:

- `manageTeam`, `manageBilling`
- `manageScim` — use the `/scim/v2` routes only; every policy that grants
  `manageTeam` grants it too
- org API keys: `viewApiKeys`, `createApiKeys` (includes revealing key
  values, and changing a key's authority — see `changesApiKeyAuthority`),
  `editApiKeys` (description, expiry, re-enable), `deleteApiKeys` (also disables);
  other members' PATs: `managePersonalAccessTokens` — see
  `canSetApiKeyDisabled` in `apiKeyAuthority.ts`
- `organizationSettings`, `viewAuditLog`
- `createPresentations`, `createDimensions`, `manageNamespaces`
- `manageCustomRoles`, `manageCustomFields`, `manageDecisionCriteria`

### Project-Scoped Permissions

Can be granted for all projects or specific projects:

- `readData`, `addComments`
- per flag entity (`Features`/`Configs`/`Constants`): `edit*Drafts`, `review*`,
  `bypassApproval*`
- `manageCodeRefs` — submit code references; also lists Feature Flag keys without
  `readData` (`GET /feature-keys`)
- `targetFeatures` — deliver a Feature Flag into another project via Targeting
  Projects; checked in the ADDED project (`canTargetFeatureProjects`,
  `holdsTargetingDestination`), unscoped for "all projects"
- `manageFeatureCustomHooks`, `manageExperimentCustomHooks` — Custom Hooks scoped
  to one Feature Flag or experiment; `manageCustomHooks` — every other scope
- `editSavedGroupDrafts`, `reviewSavedGroups`, `publishSavedGroups`,
  `revertSavedGroups`, `createSavedGroups`, `deleteSavedGroups`,
  `bypassApprovalSavedGroups`
- `createMetrics`, `createAnalyses`, `createSegments`, `managePopulations`
- `manageFactTables`, `manageFactMetrics`
- `manageTargetingAttributes`
- `createDatasources`, `editDatasourceSettings`, `runQueries`

### Environment-Scoped Permissions

Further restricted to specific environments within projects:

- per flag entity: `create*`, `publish*`, `revert*` - live writes
- per flag entity: `delete*` - archiving is environment-scoped; deleting an
  archived flag is not (pass `NO_ENVIRONMENT_BINDING`)
- `runExperiments` - Start/stop experiments
- `manageEnvironments` - Create/edit environments
- `manageSDKConnections` - Manage SDK connections
- `manageSDKWebhooks` - Manage SDK webhooks

## Frontend Permission Checking

### Using usePermissionsUtil()

The primary hook for checking permissions:

```typescript
import usePermissionsUtil from "@/hooks/usePermissionsUtils";

function MyComponent() {
  const permissionsUtil = usePermissionsUtil();

  // Global permission check
  if (!permissionsUtil.canManageTeam()) {
    return <NoAccess />;
  }

  // Project-scoped check
  if (!permissionsUtil.canCreateFeature({ project: "prj_123" })) {
    return <NoAccess />;
  }

  // Environment-scoped check
  if (!permissionsUtil.canPublishFeature(feature, ["production"])) {
    return <NoAccess />;
  }

  return <MyContent />;
}
```

### Common Permission Check Methods

```typescript
const permissionsUtil = usePermissionsUtil();

// Feature permissions
permissionsUtil.canCreateFeature({ project }, environments);
permissionsUtil.canEditFeatureDrafts(feature);
permissionsUtil.canReviewFeatureDrafts(feature, footprint, approverProjects);
permissionsUtil.canTargetFeatureProjects(addedProjects); // or "all"
permissionsUtil.canDeleteFeature(feature, environments);
permissionsUtil.canPublishFeature(feature, environments);
permissionsUtil.canRevertFeature(feature, environments);

// Experiment permissions
permissionsUtil.canCreateExperiment({ project });
permissionsUtil.canUpdateExperiment(existingExp, updatedExp);
permissionsUtil.canRunExperiment(experiment, environments);

// Metric permissions
permissionsUtil.canCreateMetric({ projects });
permissionsUtil.canUpdateMetric(existingMetric, updatedMetric);
permissionsUtil.canDeleteMetric(metric);

// Project permissions
permissionsUtil.canReadSingleProjectResource(projectId);
permissionsUtil.canReadMultiProjectResource(projectIds);
permissionsUtil.canManageSomeProjects();

// General checks
permissionsUtil.canViewFeatureModal(project);
permissionsUtil.canViewExperimentModal(project);
```

### Using Raw Permissions

For simple global permission checks:

```typescript
import usePermissions from "@/hooks/usePermissions";

function MyComponent() {
  const permissions = usePermissions();

  if (permissions.manageTeam) {
    // Show team management UI
  }

  if (permissions.viewAuditLog) {
    // Show audit log link
  }
}
```

### Conditional Rendering Pattern

```typescript
function FeatureActions({ feature }: { feature: FeatureInterface }) {
  const permissionsUtil = usePermissionsUtil();

  return (
    <div>
      {permissionsUtil.canEditFeatureDrafts(feature) && (
        <Button onClick={handleEdit}>Edit</Button>
      )}

      {permissionsUtil.canDeleteFeature(feature, NO_ENVIRONMENT_BINDING) && (
        <Button variant="danger" onClick={handleDelete}>Delete</Button>
      )}

      {permissionsUtil.canPublishFeature(feature, ["production"]) && (
        <Button onClick={handlePublish}>Publish to Production</Button>
      )}
    </div>
  );
}
```

## Backend Permission Checking

### In Controllers/Routers

Access permissions through the request context:

```typescript
import { getContextFromReq } from "back-end/src/services/organizations";

export async function updateFeature(req: AuthRequest, res: Response) {
  const context = getContextFromReq(req);
  const { id } = req.params;
  const updates = req.body;

  // Get existing document
  const feature = await getFeatureById(context, id);
  if (!feature) {
    return res.status(404).json({ error: "Feature not found" });
  }

  // Check permission. `updateFeature` writes LIVE state, so this is publish-class
  // over the environments the change reaches — draft authority alone authorizes
  // proposing a change, not landing one. Use canEditFeatureDrafts only for writes
  // that stop at a revision.
  if (
    !context.permissions.canPublishFeature(
      feature,
      Array.from(getEnabledEnvironments(feature, environmentIds)),
    )
  ) {
    context.permissions.throwPermissionError();
  }

  // Proceed with update
  const updated = await updateFeature(context, id, updates);
  res.json({ feature: updated });
}
```

> An edit is a draft plus a publish. If a handler writes live state, gating it on
> draft authority hands a drafter the publish they were deliberately not given.

### Permission Methods in Context

```typescript
const context = getContextFromReq(req);

// Global permissions
context.permissions.canManageTeam();
context.permissions.canManageOrgSettings();
context.permissions.canViewAuditLogs();
context.permissions.canManageBilling();

// Project-scoped permissions
context.permissions.canEditFeatureDrafts(feature);
// Reviewers of a strict-mode Targeting Project with its own rule are eligible
// too; the third argument is `getRevisionReviewRequirement(...).approverProjects`.
context.permissions.canReviewFeatureDrafts(
  feature,
  footprint,
  approverProjects,
);
// Targeting Projects: gate the DELTA with `holdsTargetingDestination` (shared).
// Staging writes judge it against `stagingTargetingBase` (live, the draft, and
// the revision the draft was created from); landing judges against live.
context.permissions.canTargetFeatureProjects(addedProjects);

// Environment-scoped permissions
context.permissions.canPublishFeature(feature, environments);
context.permissions.canRunExperiment(experiment, environments);
// For an experiment, resolve `environments` with getExperimentAffectedEnvs
// (services/experiments): live linked rules, changesets, AND the drafts a start
// will publish. A draft experiment is live nowhere, so live-only reach skipped
// the check at launch. assertCanRunExperimentInAffectedEnvironments wraps it.
// A scheduled experiment status change is checked twice: arming checks
// runExperiments across the reach and publishFeatures on each pending draft
// (assertCanPublishPendingFeatureDrafts), and the fire runs as the armer
// (`context.armer`: a user, an org API key with the member it named as
// `<keyId>:<memberId>`, or a scoped PAT recorded as its key, so the cap travels
// with the work; `scheduledBy` / `scheduledByApiKey`,
// getScheduledStatusContext), so the draft publish is judged as it is then.
// Never the job's own authority; only a stop staged before armers were
// recorded still runs as the owner.

// Throw error if permission denied
context.permissions.throwPermissionError();
context.permissions.throwPermissionError("Custom error message");
```

### The Acting User vs the Credential

An org API key can name a member with `X-GrowthBook-Requested-By`. A User key (`actAs: "user"`) must send the header, assumes that member's role and then is that member. A System key (`actAs: "system"`, the default) stays its own identity; the name is only logged. Check it with `actsAsUser`. The retired `requesterHeader` and `requesterPermissions` fields are converted and dropped in `migrateApiKey`.

- `context.actingPerson` (and `actingUserId`, `actingUserName`) is the signed-in user, a personal token's owner, or the member whose role an org key assumes. Use it for owners, `mine` and anything that needs a person; `context.userId` stays empty for org keys.
- `context.actorId` is who the request acts as: the person, else the key's own ID. Use it for authorship, contributors, review verdicts and author rights (acting on your own draft without draft permission, editing your own comments, retracting your own verdict).
- An org key assuming a member's role gets only what both the key's role and the member allow (`getKeyPermissionsForRequest`), and uses the member's author rights only where its own role allows the action (`context.authorRightsAllow`). Approver coverage reads a key's own role (`getApproverRoles`); keys have no teams.
- Personal resources (a member's tokens, AI conversations, Slack links, private dashboards) stay on `userId`. Deferred work runs as `context.armer`.
- Read who is behind a stored actor through the helpers in `shared/src/validators/event-user.ts`, never its raw fields: `eventUserPersonId` / `eventUserPerson` for the person, `eventUserLabel` for one line of text, `eventUserCredit` for "the person, or the key's name", and `eventUserIdentity` for who acted. A draft an org key made for a member has no `createdBy.id`. In the app, render actors with the `EventUser` component.

### In Models

Models use permission methods internally:

```typescript
class MyResourceModel extends BaseClass {
  protected canRead(doc: MyResourceInterface) {
    return this.context.permissions.canReadSingleProjectResource(doc.project);
  }

  protected canCreate() {
    return this.context.permissions.canCreateMyResource();
  }

  protected canUpdate(doc: MyResourceInterface) {
    return this.context.permissions.canUpdateMyResource(doc);
  }

  protected canDelete(doc: MyResourceInterface) {
    return this.context.permissions.canDeleteMyResource(doc);
  }
}
```

## Commercial Features

Commercial features are a separate gate from permissions. A user might have permission but the organization's plan might not include the feature.

### Frontend - Check Feature Availability

```typescript
import { useUser } from "@/services/UserContext";

function MyComponent() {
  const { hasCommercialFeature } = useUser();

  if (!hasCommercialFeature("advanced-permissions")) {
    return <UpgradePrompt />;
  }

  return <AdvancedPermissionsUI />;
}
```

### Frontend - PremiumTooltip Wrapper

Wrap premium features to show upgrade prompts:

```typescript
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";

function MyComponent() {
  return (
    <PremiumTooltip commercialFeature="advanced-permissions">
      <Button disabled={!hasFeature} onClick={handleClick}>
        Advanced Settings
      </Button>
    </PremiumTooltip>
  );
}
```

### Backend - Check Feature Availability

```typescript
import { orgHasPremiumFeature } from "back-end/src/enterprise/licenseUtil";

export async function createArchetype(req: AuthRequest, res: Response) {
  const context = getContextFromReq(req);

  // Check permission first
  if (!context.permissions.canCreateArchetype(req.body)) {
    context.permissions.throwPermissionError();
  }

  // Then check commercial feature
  if (!orgHasPremiumFeature(context.org, "archetypes")) {
    throw new PlanDoesNotAllowError("Archetypes require a Pro plan or higher");
  }

  // Proceed with creation
  const archetype = await createArchetype(context, req.body);
  res.json({ archetype });
}
```

### Common Commercial Features

- `advanced-permissions` - Custom roles and project-level permissions
- `teams` - Team management
- `audit-logging` - Audit log access
- `archetypes` - User archetypes
- `templates` - Experiment templates
- `sso` - Single sign-on
- `encrypt-features-endpoint` - SDK endpoint encryption
- `ai-suggestions` - AI-powered suggestions

## Roles and Policies

### Default Roles

| Role           | Description                   |
| -------------- | ----------------------------- |
| `noaccess`     | No permissions                |
| `readonly`     | Read-only access              |
| `collaborator` | Read + comments + ideas       |
| `visualEditor` | Visual editor access          |
| `engineer`     | Features + SDK + environments |
| `analyst`      | Analytics + metrics + SQL     |
| `experimenter` | Engineer + analyst combined   |
| `admin`        | Full access                   |

### API Key Roles

`API_KEY_ROLES` are built-in roles for automation. `getRoleById` resolves them, so
keys can hold them; `isRoleValid` refuses them, so members and teams can't.

| Role                   | Description                               |
| ---------------------- | ----------------------------------------- |
| `gbDefault_codeRefs`   | Submit code references                    |
| `gbDefault_metricSync` | Sync Fact Tables and Metrics from dbt/Git |
| `gbDefault_scim`       | Sync members and teams through SCIM       |

### How Permissions Resolve

1. User has a global role (organization-wide)
2. User can have project-specific role overrides
3. User can be on teams with their own roles
4. Permissions merge using OR logic (union)
5. Environment limits apply only to environment-scoped permissions
6. A member who is a global Admin (own role, additional role, or a team's
   global role) isn't affected by project roles; they have no effect. API keys
   and scoped tokens keep project roles binding, so member callers pass
   `{ member: true }` to `getRolePermissions`.

## Best Practices

### 1. Check Permissions Early

```typescript
// Good - check at start of handler
if (!context.permissions.canEditFeatureDrafts(feature)) {
  context.permissions.throwPermissionError();
}

// Bad - check after doing work
const revision = await createRevision(...);
if (!context.permissions.canEditFeatureDrafts(feature)) {
  throw new Error("No permission"); // the draft is already on disk
}
```

### 2. Use Specific Permission Methods

```typescript
// Good - use the specific method
if (!permissionsUtil.canEditFeatureDrafts(feature)) {
  return <NoAccess />;
}

// Bad - check raw permission without context
if (!permissions.editFeatureDrafts) {
  return <NoAccess />;
}
```

There is no "edit" verb. A content change is a draft plus a publish, so authoring
gates on `canEditFeatureDrafts` and landing gates on `canPublishFeature` with the
environments the change touches. Saved groups use the generic form directly:
`canRevisionAction("saved-group", action, obj)`.

Atoms are per entity, one per (model, action) — see `revisionPermissions.ts`.
Roles never name them: an organization grants POLICIES, and a policy bundles the
three flag entities. Add capability by adding a policy, not by exposing an atom.

### 3. Pass the Environments a Change Touches

```typescript
// Good - the environments this publish actually writes to
const canPublish = permissionsUtil.canPublishFeature(feature, changedEnvs);

// Bad - every org environment, which demands authority the change doesn't need
const canPublish = permissionsUtil.canPublishFeature(feature, allOrgEnvs);
```

Pass `NO_ENVIRONMENT_BINDING` when a change has no environment — a base Config, a
Constant's base value, deleting an already-archived flag. An empty array skips
the environment check, so never pass one by accident.

### 4. Handle Both Permission and Feature Gates

```typescript
// Frontend
const { hasCommercialFeature } = useUser();
const permissionsUtil = usePermissionsUtil();

const canAccess =
  hasCommercialFeature("feature-name") && permissionsUtil.canDoSomething();

// Backend
if (!context.permissions.canDoSomething()) {
  context.permissions.throwPermissionError();
}
if (!orgHasPremiumFeature(context.org, "feature-name")) {
  throw new PlanDoesNotAllowError("Feature not available");
}
```

### 5. Don't Hardcode Permission Logic

```typescript
// Good - use permission utilities
if (!permissionsUtil.canManageSomeProjects()) {
  return null;
}

// Bad - hardcode role checks
if (user.role !== "admin" && user.role !== "engineer") {
  return null;
}
```

## Permission Definitions Location

- Permission constants: `packages/shared/src/permissions/permissions.constants.ts`
- Permission utilities: `packages/shared/src/permissions/permissions.utils.ts`
- Permissions class: `packages/shared/src/permissions/permissionsClass.ts`
- Frontend hooks: `packages/front-end/hooks/usePermissions.ts`, `usePermissionsUtils.ts`
- Backend resolution: `packages/back-end/src/util/organization.util.ts`
