import mongoose from "mongoose";
import uniqid from "uniqid";
import { omit } from "lodash";
import { DimensionSlicesInterface } from "shared/types/dimension";
import { queriesSchema } from "./QueryModel";

const dimensionSlicesSchema = new mongoose.Schema({
  id: {
    type: String,
    unique: true,
  },
  organization: String,
  runStarted: Date,

  queries: queriesSchema,

  datasource: String,
  exposureQueryId: String,

  results: [
    {
      _id: false,
      dimension: String,
      dimensionSlices: [
        {
          _id: false,
          name: String,
          percent: Number,
        },
      ],
      totalValues: Number,
    },
  ],
  error: String,
  cancelledAt: Date,
  applyWhenFinished: Boolean,
});

// Matches and sorts the latest-run-per-query lookup
dimensionSlicesSchema.index({ organization: 1, datasource: 1, runStarted: -1 });

type DimensionSlicesDocument = mongoose.Document & DimensionSlicesInterface;

const DimensionSlicesModel = mongoose.model<DimensionSlicesInterface>(
  "DimensionSlices",
  dimensionSlicesSchema,
);

function toInterface(doc: DimensionSlicesDocument): DimensionSlicesInterface {
  const ret = doc.toJSON<DimensionSlicesDocument>();
  return omit(ret, ["__v", "_id"]);
}

export async function updateDimensionSlices(
  dimensionSlices: DimensionSlicesInterface,
  updates: Partial<DimensionSlicesInterface>,
): Promise<DimensionSlicesInterface> {
  const organization = dimensionSlices.organization;
  const id = dimensionSlices.id;
  await DimensionSlicesModel.updateOne(
    {
      organization,
      id,
    },
    {
      $set: updates,
    },
  );
  return {
    ...dimensionSlices,
    ...updates,
  };
}
export async function getDimensionSlicesById(
  organization: string,
  id: string,
): Promise<DimensionSlicesInterface | null> {
  const doc = await DimensionSlicesModel.findOne({ organization, id });

  return doc ? toInterface(doc) : null;
}

// The newest run per assignment query, from either the Dimensions page or the
// data source page
export async function getLatestDimensionSlicesByQuery(
  organization: string,
  datasource: string,
): Promise<Map<string, DimensionSlicesInterface>> {
  const docs = await DimensionSlicesModel.aggregate<DimensionSlicesInterface>([
    { $match: { organization, datasource } },
    { $sort: { runStarted: -1 } },
    { $group: { _id: "$exposureQueryId", doc: { $first: "$$ROOT" } } },
    { $replaceRoot: { newRoot: "$doc" } },
    { $project: { _id: 0, __v: 0 } },
  ]);
  return new Map(docs.map((d) => [d.exposureQueryId, d]));
}

// Newest first
export async function getRecentDimensionSlicesForQuery(
  organization: string,
  datasource: string,
  exposureQueryId: string,
  limit: number,
): Promise<DimensionSlicesInterface[]> {
  const docs = await DimensionSlicesModel.find({
    organization,
    datasource,
    exposureQueryId,
  })
    .sort({ runStarted: -1 })
    .limit(limit);
  return docs.map(toInterface);
}

export async function getDimensionSlicesByIds(
  organization: string,
  ids: string[],
): Promise<DimensionSlicesInterface[]> {
  if (!ids.length) return [];
  const docs = await DimensionSlicesModel.find({
    organization,
    id: { $in: ids },
  });
  return docs.map(toInterface);
}

export async function createDimensionSlices({
  organization,
  dataSourceId,
  queryId,
  applyWhenFinished = false,
}: {
  organization: string;
  dataSourceId: string;
  queryId: string;
  applyWhenFinished?: boolean;
}) {
  const now = new Date();
  const doc = await DimensionSlicesModel.create({
    id: uniqid("dimslice_"),
    organization,
    datasource: dataSourceId,
    exposureQueryId: queryId,
    runStarted: now,
    error: "",
    queries: [],
    applyWhenFinished,
  });

  return toInterface(doc);
}
