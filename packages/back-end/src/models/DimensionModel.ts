import mongoose from "mongoose";
import { ApiDimension } from "shared/validators";
import { DimensionInterface } from "shared/types/dimension";
import { getDimensionTiming } from "shared/experiments";
import { getConfigDimensions, usingFileConfig } from "back-end/src/init/config";
import { ApiReqContext } from "back-end/types/api";
import { ReqContext } from "back-end/types/request";
import { ALLOW_CREATE_DIMENSIONS } from "back-end/src/util/secrets";
import { touchDefinitionsVersion } from "back-end/src/models/DefinitionsVersionModel";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";

const dimensionSchema = new mongoose.Schema({
  id: String,
  organization: {
    type: String,
    index: true,
  },
  owner: String,
  managedBy: String,
  datasource: String,
  userIdType: String,
  description: String,
  name: String,
  sql: String,
  timing: String,
  nullLabel: String,
  precompute: Boolean,
  projects: { type: [String], default: undefined },
  dateCreated: Date,
  dateUpdated: Date,
});
dimensionSchema.index({ id: 1, organization: 1 }, { unique: true });
type DimensionDocument = mongoose.Document & DimensionInterface;
const DimensionModel = mongoose.model<DimensionInterface>(
  "Dimension",
  dimensionSchema,
);

function toInterface(doc: DimensionDocument): DimensionInterface {
  return doc.toJSON();
}

export async function createDimension(dimension: Partial<DimensionInterface>) {
  if (usingFileConfig() && !ALLOW_CREATE_DIMENSIONS) {
    throw new Error(
      "Cannot add new dimensions. Dimensions managed by config.yml",
    );
  }
  const created = toInterface(await DimensionModel.create(dimension));
  await touchDefinitionsVersion(created.organization);
  return created;
}

export async function findDimensionsByOrganization(organization: string) {
  const dimensions: DimensionInterface[] = [];
  // If using config.yml, fetch from there
  if (usingFileConfig()) {
    getConfigDimensions(organization).forEach((d) => {
      dimensions.push(d);
    });

    // If dimensions are locked down to just a config file, return immediately
    if (!ALLOW_CREATE_DIMENSIONS) {
      return dimensions;
    }
  }

  const docs = await DimensionModel.find({ organization });
  docs.forEach((d) => {
    dimensions.push(toInterface(d));
  });
  return dimensions;
}

export async function findDimensionsByIds(
  ids: string[],
  organization: string,
): Promise<DimensionInterface[]> {
  if (ids.length === 0) return [];

  let configDims: DimensionInterface[] = [];
  if (usingFileConfig()) {
    configDims = getConfigDimensions(organization).filter((d) =>
      ids.includes(d.id),
    );

    if (!ALLOW_CREATE_DIMENSIONS) {
      return configDims;
    }
  }

  const dbDocs = await DimensionModel.find({
    id: { $in: ids },
    organization,
  });

  return [...configDims, ...dbDocs.map(toInterface)];
}

export async function findDimensionById(id: string, organization: string) {
  // If using config.yml, check there first
  if (usingFileConfig()) {
    const doc = getConfigDimensions(organization).filter((d) => d.id === id)[0];
    if (doc) {
      return doc;
    }

    // If dimensions are locked down to just a config file & the dimension is not found, return null
    if (!ALLOW_CREATE_DIMENSIONS) {
      return null;
    }
  }

  const doc = await DimensionModel.findOne({ id, organization });

  return doc ? toInterface(doc) : null;
}

// A dimension inherits project access from its datasource, and its own
// `projects` narrow it further. One whose datasource is inaccessible or no
// longer exists is treated as not found.
export function canReadDimension(
  context: ReqContext | ApiReqContext,
  dimension: DimensionInterface,
  readableDatasourceIds: Set<string>,
): boolean {
  return (
    readableDatasourceIds.has(dimension.datasource) &&
    context.permissions.canReadMultiProjectResource(dimension.projects)
  );
}

export async function hasDimensionReadAccess(
  context: ReqContext | ApiReqContext,
  dimension: DimensionInterface,
): Promise<boolean> {
  const datasource = await getDataSourceById(context, dimension.datasource);
  return (
    !!datasource &&
    canReadDimension(context, dimension, new Set([datasource.id]))
  );
}

export async function findDimensionsByDataSource(
  datasource: string,
  organization: string,
) {
  // If using config.yml, immediately return the list from there
  if (usingFileConfig()) {
    return getConfigDimensions(organization).filter(
      (d) => d.datasource === datasource,
    );
  }

  return (await DimensionModel.find({ datasource, organization })).map(
    toInterface,
  );
}

export async function updateDimension(
  context: ReqContext | ApiReqContext,
  existing: DimensionInterface,
  updates: Partial<DimensionInterface>,
) {
  // If the dimension is managed by the config.yml, don't allow updates
  if (existing.managedBy === "config") {
    throw new Error("Cannot update. Dimension managed by config.yml");
  }
  // If the dimension is managed by the API, only allow updates via the API
  if (existing.managedBy === "api" && context.auditUser?.type !== "api_key") {
    throw new Error("Cannot update. Dimension managed by the API");
  }

  await DimensionModel.updateOne(
    { id: existing.id, organization: context.org.id },
    { $set: updates },
  );
  await touchDefinitionsVersion(context.org.id);
}

export async function deleteDimensionById(
  context: ReqContext | ApiReqContext,
  dimension: DimensionInterface,
) {
  if (dimension?.managedBy === "config") {
    throw new Error(
      "Cannot delete. This Dimension is being managed by config.yml",
    );
  }

  if (dimension?.managedBy === "api" && context.auditUser?.type !== "api_key") {
    throw new Error(
      "Cannot delete. This Dimension is being managed by the API",
    );
  }

  await DimensionModel.deleteOne({
    id: dimension.id,
    organization: context.org.id,
  });
  await touchDefinitionsVersion(context.org.id);
}

export function toDimensionApiInterface(
  dimension: DimensionInterface,
): ApiDimension {
  return {
    id: dimension.id,
    name: dimension.name,
    description: dimension.description || "",
    owner: dimension.owner || "",
    identifierType: dimension.userIdType || "user_id",
    query: dimension.sql,
    timing: getDimensionTiming(dimension),
    nullLabel: dimension.nullLabel || "",
    datasourceId: dimension.datasource || "",
    dateCreated: dimension.dateCreated?.toISOString() || "",
    dateUpdated: dimension.dateUpdated?.toISOString() || "",
    managedBy: dimension.managedBy || "",
    precompute: !!dimension.precompute,
  };
}

export async function removeProjectFromDimensions(
  project: string,
  organization: string,
) {
  await DimensionModel.updateMany(
    { organization, projects: project },
    { $pull: { projects: project }, $set: { dateUpdated: new Date() } },
  );
  await touchDefinitionsVersion(organization);
}
