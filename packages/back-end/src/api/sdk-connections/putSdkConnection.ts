import { isUndefined, omitBy } from "lodash";
import {
  JsonPatchOperation,
  sdkConnectionSettingsEqual,
} from "shared/enterprise";
import {
  SDKConnectionRevisionSnapshot,
  putSdkConnectionValidator,
} from "shared/validators";
import { withLegacySavedGroupFlag } from "shared/sdk-versioning";
import {
  findSDKConnectionById,
  toApiSDKConnectionInterface,
  editSDKConnection,
} from "back-end/src/models/SdkConnectionModel";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";
import { getAdapter } from "back-end/src/revisions";
import { canLandArchivedState } from "back-end/src/revisions/archiveTransition";
import {
  assertNoLockingScheduledDraft,
  ensureLiveRevisionExists,
} from "back-end/src/revisions/util";
import { landDirectChange } from "back-end/src/revisions/revertActions";
import { runGuardedWrite } from "back-end/src/revisions/landingSequence";
import { dispatchSdkConnectionRevisionEvent } from "back-end/src/services/sdkConnectionRevisionEvents";
import type { BypassedGate } from "back-end/src/revisions/publishGates";
import { canUseRestApiBypassSetting } from "back-end/src/api/features/reviewBypass";
import {
  sdkConnectionReviewRules,
  sdkWriteFields,
} from "back-end/src/services/sdkConnectionApprovals";
import { runValidateSdkConnectionHooks } from "back-end/src/enterprise/sandbox/sandbox-eval";
import { validatePutPayload } from "./validations";

export const putSdkConnection = createApiRequestHandler(
  putSdkConnectionValidator,
)(async (req) => {
  const sdkConnection = await findSDKConnectionById(req.context, req.params.id);
  if (!sdkConnection) {
    throw new NotFoundError("Could not find sdkConnection with that id");
  }

  const { bypassApproval } = req.body;
  const params = await validatePutPayload(
    req.context,
    sdkWriteFields(req.body),
    sdkConnection,
  );

  if (!req.context.permissions.canUpdateSDKConnection(sdkConnection, params))
    req.context.permissions.throwPermissionError();

  // Archiving is delete-class and restoring is publish-class, in the
  // connection's environment.
  if (
    params.archived !== undefined &&
    params.archived !== !!sdkConnection.archived &&
    !canLandArchivedState({
      permissions: req.context.permissions,
      model: "sdk-connection",
      entity: sdkConnection,
      archived: params.archived,
      environments: [sdkConnection.environment],
    })
  ) {
    req.context.permissions.throwPermissionError();
  }

  const liveWebhooks =
    await req.context.models.sdkWebhooks.findLiveSdkWebhooksForRevision([
      sdkConnection.id,
    ]);
  const liveEntity = { ...sdkConnection, _webhooks: liveWebhooks };

  // Omitted fields come back as `undefined` and must not blank the baseline.
  const changes = omitBy(params, isUndefined);

  const adapter = getAdapter("sdk-connection");
  const baseline = adapter.buildSnapshot(
    liveEntity,
  ) as SDKConnectionRevisionSnapshot;
  // The snapshot stores the connection flattened.
  const proposedSettings = (
    adapter.buildSnapshot({
      ...baseline.sdkConnection,
      // As the model saves it, so the revision records what goes live: the
      // deprecated saved-group flag and the format are kept in step there.
      ...withLegacySavedGroupFlag(changes, sdkConnection),
    }) as SDKConnectionRevisionSnapshot
  ).sdkConnection;

  if (sdkConnectionSettingsEqual(proposedSettings, baseline.sdkConnection)) {
    return { sdkConnection: toApiSDKConnectionInterface(sdkConnection) };
  }

  const patchOps: JsonPatchOperation[] = [
    { op: "replace", path: "/sdkConnection", value: proposedSettings },
  ];

  // Judged per scope on baseline and proposed state, not org-wide.
  const approvalRequired =
    sdkConnectionReviewRules(req.context, baseline, patchOps).length > 0;

  // A move needs bypass authority in the destination scope too.
  const restBypass = canUseRestApiBypassSetting(req);
  const canBypass =
    restBypass || adapter.canBypassApproval(req.context, baseline, patchOps);

  const bypassedGates: BypassedGate[] = [];
  if (approvalRequired) {
    if (!bypassApproval) {
      throw new BadRequestError(
        "This organization requires approvals on SDK connections. " +
          `Use \`PUT /sdk-connections-revisions/${sdkConnection.id}/new/settings\` to stage the change in a draft, ` +
          'or pass `{ "bypassApproval": true }` if you have the `bypassApprovalSDKConnections` permission.',
      );
    }
    if (!canBypass) {
      req.context.permissions.throwPermissionError();
    }
    bypassedGates.push({
      type: "approval-required",
      outcome: "bypassed",
      via: restBypass ? "restApiBypassesReviews" : "bypassApprovalPermission",
    });
  }

  if (!canBypass) {
    await assertNoLockingScheduledDraft(req.context, {
      type: "sdk-connection",
      id: sdkConnection.id,
    });
  }

  await runValidateSdkConnectionHooks({
    context: req.context,
    original: baseline,
    sdkConnection: { ...baseline, sdkConnection: proposedSettings },
  });

  await ensureLiveRevisionExists(req.context, "sdk-connection", liveEntity);

  // The engine's fences and authority checks read the root `id`, `projects`
  // and `dateUpdated` alongside the composite.
  const { merged, result: updatedSdkConnection } = await landDirectChange({
    context: req.context,
    entityType: "sdk-connection",
    entity: {
      id: sdkConnection.id,
      projects: sdkConnection.projects,
      dateUpdated: sdkConnection.dateUpdated,
      ...baseline,
    },
    patchOps,
    bypass: approvalRequired,
    canBypassLock: canBypass,
    // With these, a conflict found after the write keeps the revision as the
    // record of the change.
    changes: { sdkConnection: proposedSettings },
    write: () =>
      runGuardedWrite("sdk-connection", sdkConnection.id, () =>
        editSDKConnection(req.context, sdkConnection, changes, {
          casOnDateUpdated: sdkConnection.dateUpdated ?? null,
        }),
      ),
    // In the landing's own shape, which is what ownership is judged against.
    persistedFrom: (written) => ({
      id: written.id,
      projects: written.projects ?? [],
      dateUpdated: written.dateUpdated,
      ...(adapter.buildSnapshot({
        ...written,
        _webhooks: liveWebhooks,
      }) as SDKConnectionRevisionSnapshot),
    }),
  });
  await dispatchSdkConnectionRevisionEvent(req.context, merged, {
    type: "published",
  });

  return {
    sdkConnection: toApiSDKConnectionInterface(updatedSdkConnection),
    ...(bypassedGates.length ? { bypassedGates } : {}),
  };
});
