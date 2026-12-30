import type { Response } from "express";
import { isEqual, pick } from "lodash";
import {
  SDKConnectionInterface,
  CreateSDKConnectionParams,
  EditSDKConnectionParams,
  ProxyTestResult,
} from "shared/types/sdk-connection";
import {
  CreateSdkWebhookProps,
  WebhookInterface,
  WebhookSummary,
} from "shared/types/webhook";
import {
  createSdkWebhookValidator,
  parseSdkWebhookSnapshot,
  sdkWebhookStableId,
  SDKConnectionRevisionSnapshot,
  SDKWebhookRevisionSnapshot,
  pickSdkConnectionSettings,
  withNewSdkConnectionDefaults,
} from "shared/validators";
import {
  Revision,
  JsonPatchOperation,
  isPlainObject,
  mergeNestedBranch,
  sdkConnectionDraftSettingsAfterSave,
  sdkConnectionSettingsEqual,
} from "shared/enterprise";
import { isEmailVerificationRequired } from "back-end/src/middleware/requireVerifiedEmail";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { ApiErrorResponse } from "back-end/types/api";
import { getContextFromReq } from "back-end/src/services/organizations";
import {
  createSDKConnection,
  deleteSDKConnectionModel,
  findSDKConnectionById,
  findSDKConnectionsByOrganization,
  testProxyConnection,
} from "back-end/src/models/SdkConnectionModel";
import { queueSingleProxyUpdate } from "back-end/src/jobs/proxyUpdate";
import {
  premiumSettingsWithoutPlan,
  validateSdkConnectionChanges,
} from "back-end/src/api/sdk-connections/validations";
import { withReadablePayloadBreakdowns } from "back-end/src/services/sdkPayloadSize";
import {
  BadRequestError,
  ChangesConflictError,
  ForbiddenError,
  NotFoundError,
} from "back-end/src/util/errors";
import {
  assertCanChangeSdkWebhooks,
  sdkConnectionReviewRules,
  isSdkConnectionGated,
} from "back-end/src/services/sdkConnectionApprovals";
import {
  createOrUpdateRevision,
  applyPatchToSnapshot,
  assertNoLockingScheduledDraft,
  ensureLiveRevisionExists,
} from "back-end/src/revisions/util";
import { getAdapter } from "back-end/src/revisions";
import { runValidateSdkConnectionHooks } from "back-end/src/enterprise/sandbox/sandbox-eval";
import { publishRevision } from "back-end/src/revisions/revisionActions";
import { revertTargetState } from "back-end/src/revisions/revertActions";
import { dispatchSdkConnectionRevisionEvent } from "back-end/src/services/sdkConnectionRevisionEvents";
import {
  CONNECTION_UPDATABLE_FIELDS,
  isSdkConnectionRevert,
  restoreWebhookHeaders,
  SDKConnectionLiveSnapshot,
} from "back-end/src/revisions/adapters/sdk-connection.adapter";

const settingsConflict = (fields: string[], message: string) =>
  new ChangesConflictError(
    { fields, featureIds: [], urlRedirectIds: [], visualChangesetIds: [] },
    message,
  );

export const getSDKConnections = async (
  req: AuthRequest,
  res: Response<{
    status: 200;
    connections: SDKConnectionInterface[];
  }>,
) => {
  const context = getContextFromReq(req);
  const connections = await withReadablePayloadBreakdowns(
    context,
    await findSDKConnectionsByOrganization(context),
  );
  res.status(200).json({
    status: 200,
    connections,
  });
};

export const postSDKConnection = async (
  req: AuthRequest<Omit<CreateSDKConnectionParams, "organization">>,
  res: Response<{
    status: 200;
    connection: SDKConnectionInterface;
  }>,
) => {
  const context = getContextFromReq(req);
  const { org } = context;
  const params = req.body;

  if (!context.permissions.canCreateSDKConnection(params)) {
    context.permissions.throwPermissionError();
  }

  await validateSdkConnectionChanges(context, params);
  // A premium setting the plan doesn't cover is left off, not refused.
  const withoutPlan = Object.fromEntries(
    premiumSettingsWithoutPlan(context, params).map(([, param]) => [
      param,
      false,
    ]),
  );

  const createParams = { ...params, ...withoutPlan, organization: org.id };
  await runValidateSdkConnectionHooks({
    context,
    original: null,
    sdkConnection: {
      sdkConnection: pickSdkConnectionSettings(
        withNewSdkConnectionDefaults(createParams),
      ),
      sdkWebhooks: [],
    },
  });

  const doc = await createSDKConnection(context, createParams);

  // Baseline for history and later edits; a new connection has no webhooks.
  await ensureLiveRevisionExists(context, "sdk-connection", {
    ...doc,
    _webhooks: [],
  });

  res.status(200).json({
    status: 200,
    connection: doc,
  });
};

type PutSDKConnectionRequest = AuthRequest<
  EditSDKConnectionParams & {
    sdkWebhooks?: SDKWebhookRevisionSnapshot[];
    expected?: unknown;
  },
  { id: string },
  {
    bypassApproval?: string;
    autoPublish?: string;
    revisionId?: string;
    forceCreateRevision?: string;
    title?: string;
    comment?: string;
    revertedFrom?: string;
  }
>;

type PutSDKConnectionResponse =
  | {
      status: 200;
      requiresApproval?: false;
      revision?: Revision;
    }
  | {
      status: 202;
      requiresApproval: boolean;
      revision: Revision;
    };

export const putSDKConnection = async (
  req: PutSDKConnectionRequest,
  res: Response<PutSDKConnectionResponse | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);
  const { id } = req.params;
  const connection = await findSDKConnectionById(context, id);

  if (!connection) {
    throw new NotFoundError("Could not find SDK Connection");
  }

  if (!context.permissions.canUpdateSDKConnection(connection, req.body)) {
    context.permissions.throwPermissionError();
  }

  // A premium setting the plan doesn't cover is left off, not refused.
  const proposed: Record<string, unknown> = { ...req.body };
  for (const [, param] of premiumSettingsWithoutPlan(
    context,
    req.body,
    connection,
  )) {
    proposed[param] = false;
  }

  const liveWebhooks =
    await context.models.sdkWebhooks.findLiveSdkWebhooksForRevision([id]);

  const currentState: Record<string, unknown> = {
    ...connection,
    proxyEnabled: connection.proxy?.enabled,
    proxyHost: connection.proxy?.host,
  };

  // When updating a draft, diff against the draft's state, not the live connection.
  const revisionId = req.query.revisionId;
  let settingsComparisonBase = { ...currentState };
  let draftWebhookSnapshots: SDKWebhookRevisionSnapshot[] | null = null;
  let targetRevision: Revision | null = null;
  if (revisionId) {
    targetRevision = await context.models.revisions.getByIdReadable(revisionId);
    if (!targetRevision) {
      throw new NotFoundError("Revision not found");
    }
    // Another entity's revision as the comparison base would write its
    // settings into this connection's draft or merged history.
    if (
      targetRevision.target.type !== "sdk-connection" ||
      targetRevision.target.id !== connection.id
    ) {
      throw new BadRequestError(
        "Revision does not belong to this SDK connection",
      );
    }
    const patchedSnapshot = applyPatchToSnapshot(
      targetRevision.target.snapshot,
      targetRevision.target.proposedChanges,
    );
    settingsComparisonBase = {
      ...currentState,
      ...patchedSnapshot.sdkConnection,
    };
    draftWebhookSnapshots = (patchedSnapshot.sdkWebhooks ?? []).map(
      parseSdkWebhookSnapshot,
    );
  }

  // An absent stored value equals false/""/[] (the modals seed absent fields
  // that way), and an absent incoming value means "not sent".
  const isAbsent = (v: unknown) => v === undefined || v === null;
  const isEmptyValue = (v: unknown) =>
    v === false || v === "" || isEqual(v, []);
  const hasChanged = (newVal: unknown, oldVal: unknown): boolean => {
    if (isAbsent(newVal)) return false;
    if (isAbsent(oldVal)) return !isEmptyValue(newVal);
    return !isEqual(newVal, oldVal);
  };

  const fieldsToUpdate: Record<string, unknown> = {};
  for (const key of Object.keys(proposed)) {
    if (!CONNECTION_UPDATABLE_FIELDS.has(key)) continue;
    if (hasChanged(proposed[key], settingsComparisonBase[key])) {
      fieldsToUpdate[key] = proposed[key];
    }
  }
  await validateSdkConnectionChanges(
    context,
    fieldsToUpdate,
    settingsComparisonBase,
  );

  // The values the caller's edits were made against. A setting someone else
  // saved since is refused, for the caller to keep theirs or take the other.
  const { expected } = req.body;
  if (isPlainObject(expected)) {
    const fields = Object.keys(fieldsToUpdate).filter(
      (key) =>
        key in expected &&
        !sdkConnectionSettingsEqual(
          { [key]: expected[key] },
          { [key]: settingsComparisonBase[key] },
        ),
    );
    if (fields.length) {
      throw settingsConflict(
        fields,
        "Someone else saved changes to what you edited. Keep yours or use theirs.",
      );
    }
  }

  const forceCreateRevision = req.query.forceCreateRevision === "1";
  const bypassApproval = req.query.bypassApproval === "1";
  const autoPublish = req.query.autoPublish === "1";
  const title = req.query.title;
  const comment = req.query.comment;
  const revertedFrom = req.query.revertedFrom;

  const wantsDraft = !!revisionId || forceCreateRevision;
  const explicitPublish = bypassApproval || autoPublish;
  // No draft-intent flag is an implicit publish: the change lands now or the
  // request is refused. It never becomes a draft the caller didn't ask for.
  const wantsMerge = explicitPublish || !wantsDraft;

  const liveWebhookSnapshots = liveWebhooks.map(parseSdkWebhookSnapshot);

  const parseIncomingWebhooks = (
    value: unknown,
  ): SDKWebhookRevisionSnapshot[] | null => {
    if (!Array.isArray(value)) return null;
    return value.map((wh) => {
      const parsed = parseSdkWebhookSnapshot(wh);
      return { ...parsed, id: sdkWebhookStableId(connection.id, parsed.id) };
    });
  };

  // The webhooks this save edits: the draft's, else live's.
  const webhookBase = draftWebhookSnapshots ?? liveWebhookSnapshots;
  const sentWebhooks = parseIncomingWebhooks(req.body.sdkWebhooks);
  // Headers the client was never shown stay as they are in the state it edited.
  const incomingWebhooks =
    sentWebhooks && restoreWebhookHeaders(webhookBase, sentWebhooks);
  // Same guard as the dedicated create route; edits and removals stay open.
  const knownWebhookIds = new Set(webhookBase.map((wh) => wh.id));
  if (
    incomingWebhooks?.some((wh) => !knownWebhookIds.has(wh.id)) &&
    isEmailVerificationRequired(req)
  ) {
    throw new ForbiddenError("Verify your email address to continue.");
  }
  // The webhooks the caller's list was built from. One added or removed
  // since would be undone by it, so the save is refused.
  const expectedWebhookIds = isPlainObject(expected)
    ? expected.sdkWebhookIds
    : undefined;
  if (sentWebhooks && Array.isArray(expectedWebhookIds)) {
    const baseIds = webhookBase.map((wh) => wh.id);
    const seenIds = expectedWebhookIds.map((id) =>
      sdkWebhookStableId(connection.id, String(id)),
    );
    if (!isEqual([...baseIds].sort(), [...seenIds].sort())) {
      throw settingsConflict(
        ["sdkWebhooks"],
        "This SDK connection's webhooks changed since the page loaded them. Reload and try again.",
      );
    }
  }

  // Against the draft being edited, so setting a webhook back to live sticks.
  const hasWebhookChanges =
    incomingWebhooks !== null && !isEqual(incomingWebhooks, webhookBase);

  // The edit modals always send a publish flag, so an unchanged save is a no-op.
  if (
    Object.keys(fieldsToUpdate).length === 0 &&
    !hasWebhookChanges &&
    !forceCreateRevision
  ) {
    return res.status(200).json({ status: 200 });
  }

  // Checked up front so nothing is minted for a caller the apply would refuse.
  if (hasWebhookChanges) {
    assertCanChangeSdkWebhooks(
      context,
      { projects: connection.projects, environment: connection.environment },
      webhookBase,
      incomingWebhooks,
    );
  }

  // Editing a draft replaces its op even when the result matches live, or a
  // setting reset back to live would keep the draft's old value.
  const editsExistingDraft = !!revisionId && !explicitPublish;
  const currentSettingsSnapshot = pickSdkConnectionSettings(currentState);
  // A draft's object is its own: live fills in nothing it doesn't hold.
  const draftSettingsAfterSave = (row: Revision) =>
    pickSdkConnectionSettings(
      sdkConnectionDraftSettingsAfterSave(
        (row.target.snapshot as SDKConnectionRevisionSnapshot).sdkConnection,
        applyPatchToSnapshot(
          row.target.snapshot as SDKConnectionRevisionSnapshot,
          row.target.proposedChanges,
        ).sdkConnection,
        fieldsToUpdate,
        currentSettingsSnapshot,
      ),
    );

  // The op replaces the whole settings object, layered on the state being
  // edited (the draft's, if any); merges look inside it per setting.
  const proposedSettingsSnapshot =
    editsExistingDraft && targetRevision
      ? draftSettingsAfterSave(targetRevision)
      : pickSdkConnectionSettings({
          ...settingsComparisonBase,
          ...fieldsToUpdate,
        });

  const patchOps: JsonPatchOperation[] = [];
  // What landing this request writes, keyed like the composite snapshot.
  const desiredChanges: Record<string, unknown> = {};
  if (
    !isEqual(proposedSettingsSnapshot, currentSettingsSnapshot) ||
    (editsExistingDraft && Object.keys(fieldsToUpdate).length > 0)
  ) {
    patchOps.push({
      op: "replace",
      path: "/sdkConnection",
      value: proposedSettingsSnapshot,
    });
    desiredChanges.sdkConnection = proposedSettingsSnapshot;
  }
  if (hasWebhookChanges) {
    patchOps.push({
      op: "replace",
      path: "/sdkWebhooks",
      value: incomingWebhooks,
    });
    desiredChanges.sdkWebhooks = incomingWebhooks;
  }

  const baselineSnapshot: SDKConnectionRevisionSnapshot = {
    sdkConnection: currentSettingsSnapshot,
    sdkWebhooks: liveWebhookSnapshots,
  };
  const adapter = getAdapter("sdk-connection");
  // Answers before a revision exists, so a refused publish leaves no draft behind.
  const underReview =
    sdkConnectionReviewRules(context, baselineSnapshot, patchOps).length > 0;
  // A revert restores a state that was already reviewed, so the org can let
  // one land without approval. The change comes from the caller's body, so it
  // counts only when it is exactly what reverting to that revision does.
  const revertTarget =
    underReview && revertedFrom && context.org.settings?.revertsBypassApproval
      ? await context.models.revisions.getById(revertedFrom)
      : null;
  const revertsWithoutApproval =
    revertTarget?.status === "merged" &&
    revertTarget.target.type === "sdk-connection" &&
    revertTarget.target.id === connection.id &&
    isSdkConnectionRevert(
      baselineSnapshot,
      adapter.buildSnapshot(
        revertTargetState(revertTarget),
      ) as SDKConnectionRevisionSnapshot,
      desiredChanges,
    );
  const needsApproval = underReview && !revertsWithoutApproval;
  // A move needs bypass authority in the destination scope too.
  const canBypass = adapter.canBypassApproval(
    context,
    baselineSnapshot,
    patchOps,
  );

  // Publish gates run before the draft is minted. Publish authority is the
  // edit permission, already checked above.
  // Only the explicit admin override lands an approval-required change;
  // `autoPublish` alone means "publish if no approval is needed".
  if (wantsMerge && needsApproval) {
    if (!bypassApproval) {
      throw new BadRequestError(
        "This change requires approval. Save it as a draft revision and submit it for review.",
      );
    }
    if (!canBypass) {
      context.permissions.throwPermissionError();
    }
  }

  // The same checks the generic publish runs (premium settings, webhook
  // limits), before anything is claimed.
  if (wantsMerge) {
    await adapter.assertPublishable?.(
      context,
      baselineSnapshot,
      desiredChanges,
      {
        target: {
          type: "sdk-connection",
          id: connection.id,
          snapshot: baselineSnapshot,
          proposedChanges: patchOps,
        },
      } as unknown as Revision,
    );
  }

  // Another draft's "lock other drafts" schedule blocks this landing unless the
  // caller can bypass.
  if (wantsMerge && !canBypass) {
    await assertNoLockingScheduledDraft(context, {
      type: "sdk-connection",
      id: connection.id,
    });
  }

  const entityWithWebhooks = { ...connection, _webhooks: liveWebhooks };

  await ensureLiveRevisionExists(context, "sdk-connection", entityWithWebhooks);

  // An edit to an open draft is rebuilt from the row being written, so a save
  // someone else made to it meanwhile keeps what this one didn't touch.
  const opsFor = (row: Revision | null): JsonPatchOperation[] =>
    patchOps.map((op) => {
      if (!row) return op;
      if (op.path === "/sdkConnection") {
        return { ...op, value: draftSettingsAfterSave(row) };
      }
      if (op.path !== "/sdkWebhooks") return op;
      // Per webhook, against the list this edit was made from.
      const nested = mergeNestedBranch(
        "sdkWebhooks",
        draftWebhookSnapshots ?? [],
        applyPatchToSnapshot(
          row.target.snapshot as SDKConnectionRevisionSnapshot,
          row.target.proposedChanges,
        ).sdkWebhooks ?? [],
        incomingWebhooks,
        "proposed",
      );
      if (nested?.conflicts.length) {
        throw settingsConflict(
          ["sdkWebhooks"],
          "Someone else changed the same webhook in this draft. Reload to see theirs, then make your change again.",
        );
      }
      return nested ? { ...op, value: nested.merged } : op;
    });

  let revision = await createOrUpdateRevision(
    context,
    "sdk-connection",
    entityWithWebhooks,
    editsExistingDraft ? opsFor : patchOps,
    {
      forceCreate: wantsMerge || forceCreateRevision,
      direct: wantsMerge,
      title,
      comment,
      revertedFrom,
      revisionId: wantsDraft && !explicitPublish ? revisionId : undefined,
    },
  );

  if (!wantsMerge) {
    await dispatchSdkConnectionRevisionEvent(context, revision, {
      type: revision.id === revisionId ? "updated" : "created",
    });
    return res.status(202).json({
      status: 202,
      requiresApproval: needsApproval,
      revision,
    });
  }

  // Lands as the Publish button does: merge claimed first, a guarded write on
  // the stamp the diff was computed against, and a failed write restored from
  // what it persisted.
  const landingEntity: SDKConnectionLiveSnapshot = {
    ...baselineSnapshot,
    id: connection.id,
    projects: connection.projects,
    dateUpdated: connection.dateUpdated,
  };
  revision = await publishRevision(context, revision, landingEntity, {
    bypass: underReview,
    // They ran in `assertPublishable` above.
    skipHooks: true,
  });

  return res.status(200).json({ status: 200, revision });
};

export const deleteSDKConnection = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<{ status: 200 }>,
) => {
  const { id } = req.params;
  const context = getContextFromReq(req);

  const connection = await findSDKConnectionById(context, id);
  if (!connection) {
    throw new NotFoundError("Could not find SDK Connection");
  }

  if (!context.permissions.canDeleteSDKConnection(connection)) {
    context.permissions.throwPermissionError();
  }

  if (!connection.archived) {
    throw new BadRequestError(
      "SDK Connection must be archived before it can be deleted",
    );
  }

  await deleteSDKConnectionModel(context, connection);

  res.status(200).json({
    status: 200,
  });
};

export const checkSDKConnectionProxyStatus = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<{
    status: 200;
    result?: ProxyTestResult;
  }>,
) => {
  const { id } = req.params;
  const context = getContextFromReq(req);
  const connection = await findSDKConnectionById(context, id);

  if (!connection) {
    throw new NotFoundError("Could not find SDK Connection");
  }

  if (!context.permissions.canUpdateSDKConnection(connection, {})) {
    context.permissions.throwPermissionError();
  }

  // Under an approval rule the proxy switch changes through a draft, and an
  // archived connection serves nothing to switch on.
  const reenable =
    !connection.archived && !isSdkConnectionGated(context, connection);
  const result = await testProxyConnection(context, connection, true, reenable);

  // The healthcheck can pass while pushes still fail (e.g. a 413), so push
  // now to show the real status
  if (result && !result.error) {
    const updated = await findSDKConnectionById(context, id);
    if (updated) await queueSingleProxyUpdate(context.org.id, updated);
  }

  res.status(200).json({
    status: 200,
    result,
  });
};

export const getSDKConnectionsWebhooks = async (
  req: AuthRequest,
  res: Response<{
    status: 200;
    connections: Record<string, WebhookSummary[]>;
  }>,
) => {
  const context = getContextFromReq(req);
  const connections = await findSDKConnectionsByOrganization(context);
  const connectionIds = connections.map((conn) => conn.id);
  const allWebhooks =
    await context.models.sdkWebhooks.findAllSdkWebhooksByConnectionIds(
      connectionIds,
    );

  const webhooksByConnection: Record<string, WebhookSummary[]> = {};

  allWebhooks.forEach((webhook) => {
    const webhookSummary = pick(webhook, [
      "id",
      "name",
      "endpoint",
      "lastSuccess",
      "error",
      "dateCreated",
      "disabled",
      "consecutiveFailures",
    ]);
    webhook.sdks.forEach((sdkId) => {
      if (!webhooksByConnection[sdkId]) {
        webhooksByConnection[sdkId] = [];
      }
      webhooksByConnection[sdkId].push(webhookSummary);
    });
  });

  res.status(200).json({
    status: 200,
    connections: webhooksByConnection,
  });
};

export const getSDKConnectionWebhooks = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<{
    status: 200;
    webhooks: WebhookInterface[];
  }>,
) => {
  const context = getContextFromReq(req);
  const { id } = req.params;

  const conn = await findSDKConnectionById(context, id);
  if (!conn) {
    throw new NotFoundError("Could not find SDK connection");
  }

  const webhooks =
    await context.models.sdkWebhooks.findAllSdkWebhooksByConnection(id);

  // The shared secret and headers go only to someone who can edit every
  // connection the webhook covers. Headers are left out, not blanked, so
  // sending the row back keeps them.
  const editable =
    await context.models.sdkWebhooks.getEditableWebhookIds(webhooks);
  webhooks.forEach((w) => {
    if (!editable.has(w.id)) {
      w.signingKey = "";
      delete w.headers;
    }
  });

  res.status(200).json({
    status: 200,
    webhooks,
  });
};

export async function postSDKConnectionWebhook(
  req: AuthRequest<CreateSdkWebhookProps, { id: string }>,
  res: Response,
) {
  const context = getContextFromReq(req);
  const { webhook } = await context.models.sdkWebhooks.createForConnection(
    req.params.id,
    createSdkWebhookValidator.omit({ managedBy: true }).parse(req.body),
  );
  return res.status(200).json({
    status: 200,
    webhook,
  });
}
