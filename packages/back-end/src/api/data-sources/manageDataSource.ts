import { z } from "zod";
import { countBy, isEmpty, isEqual, isNull, omitBy } from "lodash";
import { getExposureQueryIdentifierTypes } from "shared/util";
import {
  deleteDataSourceValidator,
  postDataSourceInformationSchemaRefreshValidator,
  postDataSourceValidator,
  updateDataSourceValidator,
} from "shared/validators";
import {
  DataSourceParams,
  DataSourcePipelineSettings,
  DataSourceSettings,
  ExposureQuery,
  UserIdType,
} from "shared/types/datasource";
import {
  createDataSource,
  getDataSourceById,
  toDataSourceApiInterface,
} from "back-end/src/models/DataSourceModel";
import {
  getInformationSchemaByDatasourceId,
  updateInformationSchemaById,
} from "back-end/src/models/InformationSchemaModel";
import { queueCreateInformationSchema } from "back-end/src/jobs/createInformationSchema";
import { queueUpdateInformationSchema } from "back-end/src/jobs/updateInformationSchema";
import {
  deleteDataSourceWithChecks,
  assertKnownEnvironments,
  getForwarderEnvironmentsByDataSource,
  updateDataSourceWithChecks,
  withDefaultEventSettings,
} from "back-end/src/services/datasourceChanges";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";
import { ApiReqContext } from "back-end/types/api";
import { createApiRequestHandler } from "back-end/src/util/handler";

type SettingsInput = Omit<
  z.infer<typeof updateDataSourceValidator.bodySchema>,
  "name" | "description" | "projectIds" | "environments" | "connection"
>;

/**
 * Maps the API's names onto stored settings. Entries matched by id keep the
 * fields the API doesn't expose (e.g. dimension slices, Event Forwarder links).
 */
export function applyApiDataSourceSettings(
  input: SettingsInput,
  existing: DataSourceSettings = {},
): DataSourceSettings {
  const settings: DataSourceSettings = {
    ...existing,
    queries: { ...existing.queries },
  };

  if (input.eventTracker !== undefined) {
    // Only the Event Forwarder setup flow turns a data source into one
    if (
      input.eventTracker === "eventForwarder" &&
      existing.schemaFormat !== "eventForwarder"
    ) {
      throw new BadRequestError(
        "eventTracker can't be set to `eventForwarder`; set up an Event Forwarder in the app instead.",
      );
    }
    settings.schemaFormat = input.eventTracker;
  }
  if (input.identifierTypes) {
    const prev = new Map(
      (existing.userIdTypes ?? []).map((t) => [t.userIdType, t]),
    );
    // A field only changes when it differs from what GET shows for it, so a
    // read posted back is a no-op (Event Forwarder records refuse any edit)
    settings.userIdTypes = input.identifierTypes.map((t) => {
      const updated: UserIdType = { ...prev.get(t.id), userIdType: t.id };
      if (
        t.description !== undefined &&
        t.description !== (updated.description || "")
      ) {
        updated.description = t.description;
      }
      return updated;
    });
  }
  if (input.assignmentQueries) {
    // Older saves can repeat an id, so match repeats to stored queries in order
    const prev = new Map<string, ExposureQuery[]>();
    (existing.queries?.exposure ?? []).forEach((q) =>
      prev.set(q.id, [...(prev.get(q.id) ?? []), q]),
    );
    const repeated = Object.entries(
      countBy(
        input.assignmentQueries.filter((q) => q.id),
        (q) => q.id,
      ),
    ).find(([id, n]) => n > Math.max(1, prev.get(id)?.length ?? 0));
    if (repeated) {
      throw new BadRequestError(
        `Assignment query id \`${repeated[0]}\` appears more than once`,
      );
    }
    settings.queries = {
      ...settings.queries,
      exposure: input.assignmentQueries.map((q) => {
        const match = q.id ? prev.get(q.id)?.shift() : undefined;
        const userIdTypes =
          q.identifierTypes ??
          (q.identifierType ? [q.identifierType] : undefined);
        const updated: ExposureQuery = {
          ...(match ?? {
            userIdType: userIdTypes?.[0] ?? "",
            userIdTypes: [],
            dimensions: [],
          }),
          id: q.id ?? "",
          name: q.name,
          query: q.sql,
        };
        const shown = match ? getExposureQueryIdentifierTypes(match) : [];
        if (userIdTypes && !isEqual(userIdTypes, shown)) {
          updated.userIdTypes = userIdTypes;
        }
        if (
          q.description !== undefined &&
          q.description !== (match?.description || "")
        ) {
          updated.description = q.description;
        }
        if (
          q.includesNameColumns !== undefined &&
          q.includesNameColumns !== !!match?.hasNameCol
        ) {
          updated.hasNameCol = q.includesNameColumns;
        }
        if (
          q.dimensionColumns &&
          !isEqual(q.dimensionColumns, match?.dimensions ?? [])
        ) {
          updated.dimensions = q.dimensionColumns;
        }
        if (q.projects && !isEqual(q.projects, match?.projects ?? [])) {
          updated.projects = q.projects;
        }
        if (
          q.columnMapping &&
          !isEqual(q.columnMapping, match?.columnMapping ?? {})
        ) {
          if (isEmpty(q.columnMapping)) delete updated.columnMapping;
          else updated.columnMapping = q.columnMapping;
        }
        return updated;
      }),
    };
  }
  if (input.identifierJoinQueries) {
    settings.queries = {
      ...settings.queries,
      identityJoins: input.identifierJoinQueries.map((q) => ({
        ids: q.identifierTypes,
        query: q.sql,
      })),
    };
  }
  if (input.mixpanelSettings) {
    const m = input.mixpanelSettings;
    settings.events = {
      ...existing.events,
      ...(m.viewedExperimentEventName !== undefined && {
        experimentEvent: m.viewedExperimentEventName,
      }),
      ...(m.experimentIdProperty !== undefined && {
        experimentIdProperty: m.experimentIdProperty,
      }),
      ...(m.variationIdProperty !== undefined && {
        variationIdProperty: m.variationIdProperty,
      }),
      ...(m.extraUserIdProperty !== undefined && {
        extraUserIdProperty: m.extraUserIdProperty,
      }),
    };
  }
  if (input.pipelineSettings) {
    const { includedExperimentIds, ...pipelineSettings } =
      input.pipelineSettings;
    const merged = {
      ...existing.pipelineSettings,
      ...pipelineSettings,
    } as DataSourcePipelineSettings;
    // A change must leave settings the GET contract and runners can use; an unchanged legacy echo passes
    if (!isEqual(merged, existing.pipelineSettings)) {
      const missing: string[] = (
        [
          "allowWriting",
          "mode",
          "writeDataset",
          "unitsTableRetentionHours",
        ] as const
      ).filter((f) => (merged[f] ?? null) === null);
      if (merged.allowWriting && !merged.writeDataset) {
        missing.push("writeDataset");
      }
      if (missing.length) {
        throw new BadRequestError(
          `pipelineSettings is missing ${missing.join(", ")}.`,
        );
      }
    }
    settings.pipelineSettings = merged;
    // Every experiment is stored as no list; an empty list means none
    if (includedExperimentIds === null) {
      delete settings.pipelineSettings.includedExperimentIds;
    } else if (includedExperimentIds) {
      settings.pipelineSettings.includedExperimentIds = includedExperimentIds;
    }
  }
  // Stored as strings for the settings form
  if (input.maxConcurrentQueries !== undefined) {
    settings.maxConcurrentQueries = String(input.maxConcurrentQueries);
  }
  if (input.queryCacheTTLMins !== undefined) {
    settings.queryCacheTTLMins = String(input.queryCacheTTLMins);
  }
  return settings;
}

async function getDataSource(context: ApiReqContext, id: string) {
  const datasource = await getDataSourceById(context, id);
  if (!datasource) throw new NotFoundError(`Data source not found: ${id}`);
  return datasource;
}

export const postDataSource = createApiRequestHandler(postDataSourceValidator)(
  async (req) => {
    const { context } = req;
    const {
      name,
      description,
      projectIds,
      environments,
      connection,
      ...settingsInput
    } = req.body;
    const { type, ...params } = connection;
    if (
      !context.permissions.canCreateDataSource({ projects: projectIds, type })
    ) {
      context.permissions.throwPermissionError();
    }
    if (projectIds?.length) {
      await context.models.projects.ensureProjectsExist(projectIds);
    }
    if (environments) assertKnownEnvironments(context, environments);
    const datasource = await createDataSource(
      context,
      name,
      type,
      omitBy(params, isNull) as DataSourceParams,
      withDefaultEventSettings(applyApiDataSourceSettings(settingsInput)),
      undefined,
      description,
      projectIds,
      environments,
    );
    return { dataSource: toDataSourceApiInterface(datasource) };
  },
);

export const updateDataSource = createApiRequestHandler(
  updateDataSourceValidator,
)(async (req) => {
  const { context } = req;
  const datasource = await getDataSource(context, req.params.id);
  const {
    name,
    description,
    projectIds,
    environments,
    connection,
    ...settingsInput
  } = req.body;
  if (projectIds?.length) {
    await context.models.projects.ensureProjectsExist(projectIds);
  }
  const hasSettings = Object.keys(settingsInput).length > 0;
  const { type, ...params } = connection ?? { type: undefined };

  const { eventForwarderWarning } = await updateDataSourceWithChecks(
    context,
    datasource,
    {
      name,
      projects: projectIds,
      environments,
      type,
      params: connection && (params as Partial<DataSourceParams>),
      settings: hasSettings
        ? applyApiDataSourceSettings(settingsInput, datasource.settings)
        : undefined,
      ...(description !== undefined ? { description } : {}),
    },
  );
  const saved = await getDataSource(context, datasource.id);
  const forwarderEnvironments =
    await getForwarderEnvironmentsByDataSource(context);
  return {
    dataSource: toDataSourceApiInterface(
      saved,
      forwarderEnvironments.get(saved.id),
    ),
    ...(eventForwarderWarning ? { eventForwarderWarning } : {}),
  };
});

export const deleteDataSource = createApiRequestHandler(
  deleteDataSourceValidator,
)(async (req) => {
  const datasource = await getDataSource(req.context, req.params.id);
  await deleteDataSourceWithChecks(req.context, datasource);
  return { deletedId: datasource.id };
});

export const postDataSourceInformationSchemaRefresh = createApiRequestHandler(
  postDataSourceInformationSchemaRefreshValidator,
)(async (req) => {
  const { context } = req;
  const datasource = await getDataSource(context, req.params.id);
  const existing = await getInformationSchemaByDatasourceId(
    datasource.id,
    context.org.id,
  );
  // Same permissions as the app's create and refresh actions
  if (existing) {
    if (!context.permissions.canRunSchemaQueries(datasource)) {
      context.permissions.throwPermissionError();
    }
    // So a client polling for this refresh can't mistake the last result for it
    await updateInformationSchemaById(context.org.id, existing.id, {
      status: "PENDING",
      error: null,
    });
    await queueUpdateInformationSchema(
      datasource.id,
      context.org.id,
      existing.id,
    );
  } else {
    if (!context.permissions.canUpdateDataSourceSettings(datasource)) {
      context.permissions.throwPermissionError();
    }
    await queueCreateInformationSchema(datasource.id, context.org.id);
  }
  return { queued: true as const };
});
