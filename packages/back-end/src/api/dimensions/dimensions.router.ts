import { OpenApiRoute } from "back-end/src/util/handler";
import { getDimension } from "./getDimension";
import { postDimension } from "./postDimension";
import { listDimensions } from "./listDimensions";
import { updateDimension } from "./updateDimension";
import { deleteDimension } from "./deleteDimension";
import {
  getDimensionSettings,
  postDimensionSettings,
} from "./dimensionSettings";
import {
  getDimensionValuesForDataSource,
  getDimensionValuesRefresh,
  postDimensionValuesRefresh,
  putDimensionValues,
} from "./dimensionValues";

export const dimensionsRoutes: OpenApiRoute[] = [
  listDimensions,
  postDimension,
  getDimensionSettings,
  postDimensionSettings,
  getDimensionValuesForDataSource,
  putDimensionValues,
  postDimensionValuesRefresh,
  getDimensionValuesRefresh,
  getDimension,
  updateDimension,
  deleteDimension,
];
