import { DataSourceInterface } from "shared/types/datasource";
import { EventForwarderConfigDraft } from "shared/types/event-forwarder";
import { EventForwarderConfigInterface } from "shared/validators";
import {
  EventForwarderDatasourceParams,
  getEventForwarderSinkTypeForDatasource,
} from "shared/util";
import { usingFileConfig } from "back-end/src/init/config";
import {
  getDraftWithDatasourceBigQueryKey,
  getEventForwarderForDatasource,
  isEventForwarderDraftUnchanged,
  refreshEventForwarderConfigCredentials,
  syncEventForwarderConfigFromDatasource,
} from "back-end/src/services/eventForwarder/config";
import {
  provisionEventForwarderThroughLicenseServer,
  teardownEventForwarderInfrastructureRemote,
  updateEventForwarderCredentialsThroughLicenseServer,
} from "back-end/src/services/eventForwarder/connector";
import { runEventForwarderAccessTest } from "back-end/src/services/eventForwarder/writeAccess";
import { logger } from "back-end/src/util/logger";
import { ApiReqContext } from "back-end/types/api";
import { ReqContext } from "back-end/types/request";

async function deleteEventForwarderAndTeardown({
  context,
  datasource,
  existing,
  deleteExisting,
}: {
  context: ReqContext | ApiReqContext;
  datasource: DataSourceInterface;
  existing: EventForwarderConfigInterface;
  deleteExisting: () => Promise<void>;
}): Promise<void> {
  const datasourceSinkType = getEventForwarderSinkTypeForDatasource(datasource);
  const sinkType = datasourceSinkType ?? existing.sinkType;
  if (!datasourceSinkType) {
    logger.warn(
      {
        organizationId: context.org.id,
        datasourceId: datasource.id,
        datasourceType: datasource.type,
        sinkType,
        eventForwarderConfigId: existing.id,
      },
      "Event forwarder sync: datasource type has no event-forwarder sink; falling back to config sink type before deletion",
    );
  }

  const snapshot = {
    organizationId: context.org.id,
    datasourceId: datasource.id,
    sinkType,
    topic: existing.topic?.trim() || undefined,
    connectorName: existing.connectorName?.trim() || undefined,
    connectorId: existing.connectorId?.trim() || undefined,
    eventForwarderConfigId: existing.id,
  };

  switch (sinkType) {
    case "bigquery":
    case "snowflake":
    case "databricks": {
      logger.info(
        {
          organizationId: context.org.id,
          eventForwarderConfigId: snapshot.eventForwarderConfigId,
        },
        "Event forwarder sync: invoking teardown via license server",
      );
      try {
        await teardownEventForwarderInfrastructureRemote({
          organizationId: snapshot.organizationId,
          datasourceId: snapshot.datasourceId,
          sinkType: snapshot.sinkType,
          topic: snapshot.topic,
          connectorName: snapshot.connectorName,
          connectorId: snapshot.connectorId,
        });
        logger.info(
          {
            organizationId: context.org.id,
            eventForwarderConfigId: snapshot.eventForwarderConfigId,
          },
          "Event forwarder sync: license-server teardown completed",
        );
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Unknown teardown error";
        logger.error(
          {
            err: error,
            organizationId: context.org.id,
            eventForwarderConfigId: snapshot.eventForwarderConfigId,
            snapshot,
          },
          "Event forwarder teardown via license server failed; Mongo row retained for retry",
        );
        try {
          await context.auditLog({
            entity: {
              object: "eventForwarderConfig",
              id: snapshot.eventForwarderConfigId,
              name: "",
            },
            event: "eventForwarderConfig.teardownFailure",
            details: JSON.stringify({
              error: message,
              datasourceId: snapshot.datasourceId,
              topic: snapshot.topic,
              connectorName: snapshot.connectorName,
              connectorId: snapshot.connectorId,
              manualHint:
                "Event forwarder config was not removed. Retry disconnect from GrowthBook.",
            }),
          });
        } catch (auditErr) {
          logger.error(
            auditErr,
            "Failed to write audit log for event forwarder teardown failure",
          );
        }
        throw new Error(
          `Event forwarder teardown failed: ${message}. Config was not removed — retry disconnect.`,
        );
      }
      break;
    }
    default: {
      logger.info(
        {
          organizationId: context.org.id,
          sinkType,
          eventForwarderConfigId: snapshot.eventForwarderConfigId,
        },
        "Event forwarder sync: skipping teardown for sink type",
      );
    }
  }

  await deleteExisting();
}

export async function deleteEventForwarderConfigForDatasource(
  context: ReqContext,
  datasource: DataSourceInterface,
  existing: EventForwarderConfigInterface,
): Promise<void> {
  // Does not delete the Events fact table, exposure queries, or feature usage
  // queries — those remain on the datasource until it is deleted.
  await deleteEventForwarderAndTeardown({
    context,
    datasource,
    existing,
    deleteExisting: async () => {
      await context.models.eventForwarderConfigs.delete(existing);
    },
  });
}

/**
 * After removing a datasource: if a per-datasource event forwarder row exists for this id,
 * tear it down via the license server first, then delete the Mongo row.
 */
export async function syncEventForwarderAfterDatasourceDeleted(
  context: ReqContext | ApiReqContext,
  datasource: DataSourceInterface,
): Promise<void> {
  logger.info(
    {
      organizationId: context.org.id,
      datasourceId: datasource.id,
      datasourceType: datasource.type,
    },
    "Event forwarder sync after datasource delete: starting",
  );

  if (usingFileConfig()) {
    logger.info(
      {
        organizationId: context.org.id,
        datasourceId: datasource.id,
      },
      "Event forwarder sync after datasource delete: skipped (config.yml / file config mode)",
    );
    return;
  }

  const sinkType = getEventForwarderSinkTypeForDatasource(datasource);
  if (!sinkType) {
    logger.info(
      {
        organizationId: context.org.id,
        datasourceId: datasource.id,
        datasourceType: datasource.type,
      },
      "Event forwarder sync after datasource delete: datasource type has no event-forwarder sink (no row to reconcile)",
    );
    return;
  }

  // Bypass read permission — datasource delete is authorized separately; we must
  // still find the row to tear it down (see model JSDoc).
  const existing =
    await context.models.eventForwarderConfigs.getByDatasourceIdForDatasourceCascade(
      datasource.id,
    );
  if (!existing) {
    logger.info(
      {
        organizationId: context.org.id,
        datasourceId: datasource.id,
        sinkType,
      },
      "Event forwarder sync after datasource delete: no event forwarder config for this datasource — skipping teardown and cascade delete",
    );
    return;
  }

  logger.info(
    {
      organizationId: context.org.id,
      datasourceId: datasource.id,
      sinkType,
      eventForwarderConfigId: existing.id,
    },
    "Event forwarder sync after datasource delete: tearing down via license server before removing event forwarder row",
  );

  await deleteEventForwarderAndTeardown({
    context,
    datasource,
    existing,
    deleteExisting: async () => {
      await context.models.eventForwarderConfigs.deleteForDatasourceCascade(
        existing,
      );
    },
  });
}

export async function syncEventForwarderAfterDatasourceUpdate({
  context,
  datasource,
  eventForwarderConfig,
  datasourceParams,
  didUpdateDatasourceParams,
  didSubmitPrivateKey,
}: {
  context: ReqContext;
  datasource: DataSourceInterface;
  eventForwarderConfig?: EventForwarderConfigDraft | null;
  datasourceParams: EventForwarderDatasourceParams;
  didUpdateDatasourceParams: boolean;
  didSubmitPrivateKey: boolean;
}): Promise<void> {
  if (eventForwarderConfig === null) {
    throw new Error(
      "Cannot remove an Event Forwarder via datasource update. Use DELETE /datasource/:id/event-forwarder instead.",
    );
  }

  if (eventForwarderConfig !== undefined) {
    const existing = await getEventForwarderForDatasource(
      context,
      datasource.id,
    );

    if (isEventForwarderDraftUnchanged(eventForwarderConfig, existing)) {
      return;
    }

    const syncedEventForwarderConfig =
      await syncEventForwarderConfigFromDatasource({
        context,
        datasource,
        draft: eventForwarderConfig,
        datasourceParams,
      });
    await provisionEventForwarderThroughLicenseServer(
      context,
      syncedEventForwarderConfig,
      datasourceParams,
      { restartAfterProvision: !!existing?.connectorName?.trim() },
    );
    return;
  }

  if (!didUpdateDatasourceParams) {
    return;
  }

  const existing = await getEventForwarderForDatasource(context, datasource.id);
  // Destination is chosen later, or setup never got far enough to create a
  // connector (e.g. `recordEventForwarderCreateFailure` left an `error` row
  // from a failed first attempt). Refreshing credentials here would validate
  // an empty sink and flip status to "pending", but
  // `updateEventForwarderCredentialsThroughLicenseServer` silently no-ops
  // without a `connectorName` — leaving the forwarder stuck "pending"
  // forever with its original error cleared. Only a real retry through
  // provisioning can move it forward.
  if (
    !existing ||
    existing.status === "unconfigured" ||
    !existing.connectorName?.trim()
  ) {
    return;
  }

  // Other connection edits must not replace the forwarder's key or its endpoint
  const newKeyDraft = didSubmitPrivateKey
    ? getDraftWithDatasourceBigQueryKey(existing, datasourceParams)
    : null;
  if (newKeyDraft && datasourceParams) {
    const { sinkWrite } = (
      await runEventForwarderAccessTest(context, {
        datasource,
        params: datasourceParams,
        draft: newKeyDraft,
        existingModel: existing,
      })
    ).results;
    if (sinkWrite.result !== "success") {
      throw new Error(
        `The new service account key failed the write access test, so the Event Forwarder is still using its previous key. Grant the new key's service account write access to the Event Forwarder's dataset, then save the key again. Keep the previous key active until then. Error: ${sinkWrite.resultMessage}`,
      );
    }
  }

  const refreshedConfig = await refreshEventForwarderConfigCredentials(
    context,
    datasource,
    datasourceParams,
    newKeyDraft,
  );
  await updateEventForwarderCredentialsThroughLicenseServer(
    context,
    refreshedConfig,
  );
}
